import {NoImageOccurrencesError} from '@appium/opencv';
import {logger} from '@appium/support';
import type {AppiumLogger, Element, ExternalDriver, Rect, Size} from '@appium/types';
import {errors} from 'appium/driver.js';
import {ConditionUnmetError} from 'asyncbox';
import {LRUCache} from 'lru-cache';
import sharp, {type Sharp} from 'sharp';

import {compareImages} from './compare.js';
import {
  DEFAULT_FIX_IMAGE_TEMPLATE_SCALE,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATE_IMAGE_SCALE,
  MATCH_TEMPLATE_MODE,
} from './constants.js';
import {ImageElement} from './image-element.js';
import type {
  ElementsCacheOverflowPolicy,
  FindByImageOptions,
  ImageSettings,
  ImageTemplateSettings,
  OccurrenceResultWithVisualization,
  Screenshot,
  ScreenshotScale,
} from './types.js';

// Used to compare ratio and screen width
// Pixel is basically under 1080 for example. 100K is probably enough for a while.
const FLOAT_PRECISION = 100000;
const MAX_CACHE_ITEMS = 100;
const MAX_CACHE_SIZE_BYTES = 100 * 1024 * 1024;

// The message covers errors of asyncbox < 6.6.0 (no `code`)
const LEGACY_CONDITION_UNMET_PATTERN = /Condition unmet/;

type ImageMatchOptions = {
  multiple: boolean;
  containerRect: Rect | null;
  getContainerRect: (() => Promise<Rect>) | null;
  pixelScale: ScreenshotScale | null;
};

type WaitForMatchesOptions = ImageMatchOptions & {
  ignoreDefaultImageTemplateScale: boolean;
};

type CreateImageElementsOptions = ImageMatchOptions & {
  shouldCheckStaleness: boolean;
  rectInPixels: boolean;
  overflowPolicy: ElementsCacheOverflowPolicy;
};

type ScreenshotForImageFind = Screenshot & {
  scale?: ScreenshotScale;
  crop?: Rect | null;
  /** Screenshot pixels per device point, set when a native container was converted to pixels */
  pixelScale?: ScreenshotScale;
};

export interface ImageElementFinderOpts {
  /** The maximum total size of the cached elements in bytes */
  maxSizeBytes?: number;
  /** The logger to write the finder (and its elements) messages to */
  log?: AppiumLogger;
}

export class ImageElementFinder {
  private _imgElCache: LRUCache<string, ImageElement>;

  private readonly _maxItems: number;
  private readonly _maxSizeBytes: number;

  private readonly log: AppiumLogger;

  constructor(max: number = MAX_CACHE_ITEMS, opts: ImageElementFinderOpts = {}) {
    const {maxSizeBytes = MAX_CACHE_SIZE_BYTES, log = logger.getLogger('ImageElementFinder')} = opts;
    this.log = log;
    this._maxItems = max;
    this._maxSizeBytes = maxSizeBytes;
    this._imgElCache = new LRUCache({
      max,
      maxSize: maxSizeBytes,
      sizeCalculation: (imgEl) => this.sizeOf(imgEl),
    });
  }

  registerImageElement(imgEl: ImageElement): Element {
    this.assertFitsCache(imgEl);
    this._imgElCache.set(imgEl.id, imgEl);
    return imgEl.asElement();
  }

  /**
   * Registers as many elements as the cache can hold at once, in order.
   * The rest is dropped, so that every returned element id stays resolvable,
   * or the call fails if the overflow policy is `throw`.
   */
  registerImageElements(imgEls: ImageElement[], overflowPolicy: ElementsCacheOverflowPolicy = 'truncate'): Element[] {
    const kept: ImageElement[] = [];
    let totalSize = 0;
    for (const imgEl of imgEls) {
      const size = this.sizeOf(imgEl);
      if (kept.length === 0) {
        this.assertFitsCache(imgEl);
      } else if (kept.length >= this._maxItems || totalSize + size > this._maxSizeBytes) {
        break;
      }
      kept.push(imgEl);
      totalSize += size;
    }
    if (kept.length < imgEls.length) {
      if (overflowPolicy === 'throw') {
        throw new errors.InvalidArgumentError(
          `Found ${imgEls.length} elements, which exceeds the element cache limits ` +
            `(${this._maxItems} elements, ${this._maxSizeBytes} bytes). Use a narrower locator ` +
            `or set the 'elementsCacheOverflowPolicy' setting to 'truncate'`,
        );
      }
      this.log.warn(
        `Found ${imgEls.length} elements, but only the first ${kept.length} are returned ` +
          `because of the element cache limits (${this._maxItems} elements, ` +
          `${this._maxSizeBytes} bytes). Use a narrower locator`,
      );
    }
    return kept.map((imgEl) => this.registerImageElement(imgEl));
  }

  getImageElement(imgElId: string): ImageElement | undefined {
    return this._imgElCache.get(imgElId);
  }

  clearImageElements(): void {
    this._imgElCache.clear();
  }

  /**
   * Find a screen rect represented by an ImageElement corresponding to an image
   * template sent in by the client
   *
   * @param template - image used as a template to be matched in the screenshot
   * @param driver
   * @param opts - additional options
   *
   * @returns WebDriver element with a special id prefix
   */
  async findByImage(
    template: Buffer,
    driver: ExternalDriver,
    {
      shouldCheckStaleness = false,
      multiple = false,
      ignoreDefaultImageTemplateScale = false,
      containerRect: inheritedContainerRect = null,
      getContainerRect = null,
      pixelScale = null,
      containerRectInPixels = null,
    }: FindByImageOptions = {},
  ): Promise<Element | Element[] | ImageElement> {
    const settings: ImageSettings = {...DEFAULT_SETTINGS, ...driver.settings.getSettings()};
    // The inherited container may come from the other normalization mode, so bring it to the current one
    const inPixels = !settings.fixImageFindScreenshotDims;
    let containerRect = inheritedContainerRect;
    if (containerRect && pixelScale && containerRectInPixels !== null && containerRectInPixels !== inPixels) {
      const {xScale, yScale} = pixelScale;
      const [kx, ky] = inPixels ? [xScale, yScale] : [1 / xScale, 1 / yScale];
      containerRect = {
        x: containerRect.x * kx,
        y: containerRect.y * ky,
        width: containerRect.width * kx,
        height: containerRect.height * ky,
      };
    }
    this.log.info(`Finding image element with match threshold ${settings.imageMatchThreshold}`);
    if (!driver.getWindowRect) {
      throw new Error("This driver does not support the required 'getWindowRect' command");
    }
    const screenRect = await driver.getWindowRect();
    const screenSize: Size = {
      width: screenRect.width,
      height: screenRect.height,
    };

    // someone might have sent in a template that's larger than the screen
    // dimensions. If so let's check and cut it down to size since the algorithm
    // will not work unless we do. But because it requires some potentially
    // expensive commands, only do this if the user has requested it in settings.
    // A native container is sized later against its crop, as its bounds are in points.
    if (settings.fixImageTemplateSize && !getContainerRect) {
      template = await this.ensureTemplateSize(template, {
        width: containerRect ? containerRect.width : screenSize.width,
        height: containerRect ? containerRect.height : screenSize.height,
      });
    }

    const lookup = await this.waitForMatches(template, driver, screenSize, settings, {
      multiple,
      ignoreDefaultImageTemplateScale,
      containerRect,
      getContainerRect,
      pixelScale,
    });
    if (lookup.matches.length === 0) {
      if (multiple) {
        return [];
      }
      throw new errors.NoSuchElementError();
    }

    return this.createImageElements(lookup.matches, lookup.template, {
      shouldCheckStaleness,
      multiple,
      containerRect,
      getContainerRect,
      pixelScale: lookup.pixelScale,
      rectInPixels: inPixels,
      overflowPolicy: normalizeOverflowPolicy(settings.elementsCacheOverflowPolicy),
    });
  }

  /**
   * Ensure that the image template sent in for a find is of a suitable size
   *
   * @param template - template image
   * @param maxSize - size of the bounding rectangle
   *
   * @returns image, potentially resized
   */
  async ensureTemplateSize(template: Buffer, maxSize: Size): Promise<Buffer> {
    const imgObj = sharp(template);
    const {width: tplWidth, height: tplHeight} = await imgObj.metadata();
    if (tplWidth == null || tplHeight == null) {
      throw new Error(`Template width/height cannot be determined. Is it a valid image?`);
    }

    this.log.info(
      `Template image is ${tplWidth}x${tplHeight}. Bounding rectangle size is ${maxSize.width}x${maxSize.height}`,
    );
    // if the template fits inside the screen dimensions, we're good
    if (tplWidth <= maxSize.width && tplHeight <= maxSize.height) {
      return template;
    }

    this.log.info(
      `Scaling template image from ${tplWidth}x${tplHeight} to match ` +
        `the bounding rectangle at ${maxSize.width}x${maxSize.height}`,
    );
    // otherwise, scale it to fit inside the bounding rectangle dimensions:
    // https://sharp.pixelplumbing.com/api-resize
    return await imgObj
      .resize({
        width: Math.trunc(maxSize.width),
        height: Math.trunc(maxSize.height),
        fit: 'inside',
      })
      .toBuffer();
  }

  /**
   * Get the screenshot image that will be used for find by element, potentially
   * altering it in various ways based on user-requested settings
   *
   * @param driver
   * @param screenSize - The original size of the screen
   * @param containerRect - When set, the screenshot is cropped to this rectangle
   * @param containerInPoints - Whether `containerRect` is in device points rather than screenshot pixels
   *
   * @returns PNG screenshot, its scale, and the cropped rectangle when `containerRect` is set
   */
  async getScreenshotForImageFind(
    driver: ExternalDriver,
    screenSize: Size,
    containerRect?: Rect | null,
    containerInPoints = false,
  ): Promise<ScreenshotForImageFind> {
    if (!driver.getScreenshot) {
      throw new Error("This driver does not support the required 'getScreenshot' command");
    }
    const settings: ImageSettings = {...DEFAULT_SETTINGS, ...driver.settings.getSettings()};
    const {fixImageFindScreenshotDims} = settings;

    const screenshot = Buffer.from(await driver.getScreenshot(), 'base64');
    // screenshot pixels per device point of the unmodified screenshot
    let rawPixelScale: ScreenshotScale | undefined;
    const applyContainer = async (
      image: Buffer,
      scale?: ScreenshotScale,
      source?: {img: Sharp; size: Size},
    ): Promise<ScreenshotForImageFind> => {
      const out: ScreenshotForImageFind = {screenshot: image};
      if (scale) {
        out.scale = scale;
      }
      if (!containerRect) {
        return out;
      }
      const img = source?.img ?? sharp(image);
      let rect = containerRect;
      // Without verification the screenshot may be in pixels while the container is in points
      if (containerInPoints && !source) {
        const converted = await this.pointsToPixels(img, containerRect, screenSize);
        rect = converted.rect;
        rawPixelScale = converted.scale;
      }
      if (containerInPoints && rawPixelScale) {
        out.pixelScale = rawPixelScale;
      }
      const cropped = await this.cropScreenshot(img, rect, source?.size);
      out.screenshot = cropped?.image ?? image;
      out.crop = cropped?.rect ?? null;
      return out;
    };

    // if the user has requested not to correct for aspect or size differences
    // between the screenshot and the screen, just return the screenshot now
    if (!fixImageFindScreenshotDims) {
      this.log.info(`Not verifying screenshot dimensions match screen`);
      return await applyContainer(screenshot);
    }

    if (screenSize.width < 1 || screenSize.height < 1) {
      this.log.warn(
        `The retrieved screen size ${screenSize.width}x${screenSize.height} does ` +
          `not seem to be valid. No changes will be applied to the screenshot`,
      );
      return await applyContainer(screenshot);
    }

    // otherwise, do some verification on the screenshot to make sure it matches
    // the screen size and aspect ratio
    this.log.info('Verifying screenshot size and aspect ratio');

    let imgObj = sharp(screenshot);
    let shotWidth: number | undefined;
    let shotHeight: number | undefined;
    try {
      ({width: shotWidth, height: shotHeight} = await imgObj.metadata());
    } catch (err) {
      if (!containerRect) {
        throw err;
      }
      throw invalidScreenshotError(err);
    }

    if (!shotWidth || shotWidth < 1 || !shotHeight || shotHeight < 1) {
      if (containerRect) {
        throw invalidScreenshotError();
      }
      this.log.warn(
        `The retrieved screenshot size ${shotWidth}x${shotHeight} does ` +
          `not seem to be valid. No changes will be applied to the screenshot`,
      );
      return {screenshot};
    }

    if (containerInPoints) {
      rawPixelScale = pixelScaleOf({width: shotWidth, height: shotHeight}, screenSize);
    }

    if (screenSize.width === shotWidth && screenSize.height === shotHeight) {
      // the height and width of the screenshot and the device screen match, which
      // means we should be safe when doing template matches
      this.log.info('Screenshot size matched screen size');
      return await applyContainer(screenshot, undefined, {
        img: imgObj,
        size: {width: shotWidth, height: shotHeight},
      });
    }

    // otherwise, if they don't match, it could spell problems for the accuracy
    // of coordinates returned by the image match algorithm, since we match based
    // on the screenshot coordinates not the device coordinates themselves. There
    // are two potential types of mismatch: aspect ratio mismatch and scale
    // mismatch. We need to detect and fix both

    const scale: ScreenshotScale = {xScale: 1.0, yScale: 1.0};

    const screenAR = screenSize.width / screenSize.height;
    const shotAR = shotWidth / shotHeight;
    if (Math.round(screenAR * FLOAT_PRECISION) === Math.round(shotAR * FLOAT_PRECISION)) {
      this.log.info(
        `Screenshot aspect ratio '${shotAR}' (${shotWidth}x${shotHeight}) matched ` +
          `screen aspect ratio '${screenAR}' (${screenSize.width}x${screenSize.height})`,
      );
    } else {
      this.log.warn(
        `When trying to find an element, determined that the screen ` +
          `aspect ratio and screenshot aspect ratio are different. Screen ` +
          `is ${screenSize.width}x${screenSize.height} whereas screenshot is ` +
          `${shotWidth}x${shotHeight}.`,
      );

      // In the case where the x-scale and y-scale are different, we need to decide
      // which one to respect, otherwise the screenshot and template will end up
      // being resized in a way that changes its aspect ratio (distorts it). For example, let's say:
      // this.getScreenshot(shotWidth, shotHeight) is 540x397,
      // this.getDeviceSize(screenWidth, screenHeight) is 1080x1920.
      // The ratio would then be {xScale: 0.5, yScale: 0.2}.
      // In this case, we must use `yScale: 0.2` as scaleFactor, because
      // if we select the xScale, the height will be bigger than real screenshot size
      // which is used to image comparison by OpenCV as a base image.
      // All of this is primarily useful when the screenshot is a horizontal slice taken out of the
      // screen (for example not including top/bottom nav bars)
      const xScale = (1.0 * shotWidth) / screenSize.width;
      const yScale = (1.0 * shotHeight) / screenSize.height;
      const scaleFactor = Math.min(xScale, yScale);
      const [newWidth, newHeight] = [shotWidth * scaleFactor, shotHeight * scaleFactor].map(Math.trunc);

      this.log.warn(
        `Resizing screenshot to ${newWidth}x${newHeight} to match ` +
          `screen aspect ratio so that image element coordinates have a ` +
          `greater chance of being correct.`,
      );
      imgObj = imgObj.resize({
        width: newWidth,
        height: newHeight,
        fit: 'fill',
      });

      scale.xScale *= scaleFactor;
      scale.yScale *= scaleFactor;
      shotWidth = newWidth;
      shotHeight = newHeight;
    }

    // Resize based on the screen dimensions only if both width and height are mismatched
    // since except for that, it might be a situation which is different window rect and
    // screenshot size like `@driver.window_rect #=>x=0, y=0, width=1080, height=1794` and
    // `"deviceScreenSize"=>"1080x1920"`
    if (screenSize.width !== shotWidth && screenSize.height !== shotHeight) {
      this.log.info(
        `Scaling screenshot from ${shotWidth}x${shotHeight} to match ` +
          `screen at ${screenSize.width}x${screenSize.height}`,
      );
      imgObj = imgObj.resize({
        width: Math.trunc(screenSize.width),
        height: Math.trunc(screenSize.height),
        fit: 'fill',
      });

      scale.xScale *= (1.0 * screenSize.width) / shotWidth;
      scale.yScale *= (1.0 * screenSize.height) / shotHeight;
    }

    if (!containerRect) {
      return {screenshot: await imgObj.toBuffer(), scale};
    }
    // sharp runs extract before resize, so crop the resized pixels without encoding them first
    const {data, info} = await imgObj.raw().toBuffer({resolveWithObject: true});
    const size = {width: info.width, height: info.height};
    return await applyContainer(data, scale, {
      img: sharp(data, {raw: {...size, channels: info.channels}}),
      size,
    });
  }

  /**
   * Get a image that will be used for template matching.
   * Returns scaled image if scale ratio is provided.
   *
   * @param template - image used as a template to be matched in the screenshot
   * @param opts - Image template scale related options
   *
   * @returns scaled template screenshot
   */
  async fixImageTemplateScale(template: Buffer, opts?: ImageTemplateSettings): Promise<Buffer> {
    if (!opts) {
      return template;
    }

    const {
      fixImageTemplateScale: fixTplScale = false,
      defaultImageTemplateScale: initialDefaultImageTemplateScale = DEFAULT_TEMPLATE_IMAGE_SCALE,
      ignoreDefaultImageTemplateScale = false,
      xScale: initialXScale = DEFAULT_FIX_IMAGE_TEMPLATE_SCALE,
      yScale: initialYScale = DEFAULT_FIX_IMAGE_TEMPLATE_SCALE,
    } = opts;

    let defaultImageTemplateScale = initialDefaultImageTemplateScale;
    let xScale = initialXScale;
    let yScale = initialYScale;

    if (ignoreDefaultImageTemplateScale) {
      defaultImageTemplateScale = DEFAULT_TEMPLATE_IMAGE_SCALE;
    }

    // Default
    if (defaultImageTemplateScale === DEFAULT_TEMPLATE_IMAGE_SCALE && !fixTplScale) {
      return template;
    }

    // Calculate xScale and yScale Appium should scale
    if (fixTplScale) {
      xScale *= defaultImageTemplateScale;
      yScale *= defaultImageTemplateScale;
    } else {
      xScale = yScale = 1 * defaultImageTemplateScale;
    }

    // xScale and yScale can be NaN if defaultImageTemplateScale is string, for example
    if (!parseFloat(String(xScale)) || !parseFloat(String(yScale))) {
      return template;
    }

    // Return if the scale is default, 1, value
    if (
      Math.round(xScale * FLOAT_PRECISION) === Math.round(DEFAULT_FIX_IMAGE_TEMPLATE_SCALE * FLOAT_PRECISION) &&
      Math.round(yScale * FLOAT_PRECISION) === Math.round(DEFAULT_FIX_IMAGE_TEMPLATE_SCALE * FLOAT_PRECISION)
    ) {
      return template;
    }

    let imgObj = sharp(template);
    const {width: baseTempWidth, height: baseTempHeigh} = await imgObj.metadata();
    if (baseTempWidth == null || baseTempHeigh == null) {
      throw new Error(`Template width/height cannot be determined. Is it a valid image?`);
    }

    const scaledWidth = baseTempWidth * xScale;
    const scaledHeight = baseTempHeigh * yScale;
    this.log.info(`Scaling template image from ${baseTempWidth}x${baseTempHeigh} to ${scaledWidth}x${scaledHeight}`);
    this.log.info(`The ratio is ${xScale} and ${yScale}`);
    imgObj = imgObj.resize({
      width: Math.trunc(scaledWidth),
      height: Math.trunc(scaledHeight),
      fit: 'fill',
    });
    return await imgObj.toBuffer();
  }

  /**
   * Matches the template against screenshots until a match is accepted or the implicit wait ends.
   *
   * @returns The accepted matches and the template they were matched with
   */
  private async waitForMatches(
    template: Buffer,
    driver: ExternalDriver,
    screenSize: Size,
    settings: ImageSettings,
    {multiple, ignoreDefaultImageTemplateScale, containerRect, getContainerRect, pixelScale}: WaitForMatchesOptions,
  ): Promise<{matches: OccurrenceResultWithVisualization[]; template: Buffer; pixelScale: ScreenshotScale | null}> {
    const matches: OccurrenceResultWithVisualization[] = [];
    // The prepared template is cached per crop size, and always derived from the original one
    const originalTemplate = template;
    let preparedKey: string | null = null;
    let templateSize: Size | null = null;
    let matchPixelScale = pixelScale;
    const performLookup = async (): Promise<boolean> => {
      try {
        // the best match on the whole screen may be outside the container, so only search inside it.
        // A native container may have moved since the previous attempt, so resolve its bounds again.
        const nativeRect = !containerRect && getContainerRect ? await getContainerRect() : null;
        const {
          screenshot,
          scale,
          crop,
          pixelScale: lookupPixelScale,
        } = await this.getScreenshotForImageFind(driver, screenSize, containerRect ?? nativeRect, Boolean(nativeRect));
        if (crop === null) {
          return false;
        }
        matchPixelScale = lookupPixelScale ?? matchPixelScale;

        // A native container may change its visible size between attempts
        const key = nativeRect && crop ? `${crop.width}x${crop.height}` : '';
        if (preparedKey !== key) {
          let prepared = originalTemplate;
          if (nativeRect && settings.fixImageTemplateSize && crop) {
            prepared = await this.ensureTemplateSize(prepared, crop);
          }
          template = await this.fixImageTemplateScale(prepared, {
            defaultImageTemplateScale: settings.defaultImageTemplateScale,
            ignoreDefaultImageTemplateScale,
            // the template of an already found element is scaled to the screenshot
            fixImageTemplateScale: settings.fixImageTemplateScale && !ignoreDefaultImageTemplateScale,
            ...scale,
          });
          templateSize = await imageSize(template);
          preparedKey = key;
        }

        // OpenCV swaps the images when the template is larger than the searched area, so such a
        // match would be outside of the container
        if (crop && templateSize && (templateSize.width > crop.width || templateSize.height > crop.height)) {
          this.log.debug(`The template ${templateSize.width}x${templateSize.height} is larger than the search area`);
          return false;
        }

        const comparisonOpts: any = {
          threshold: settings.imageMatchThreshold,
          visualize: settings.getMatchedImageResult,
          multiple,
        };
        if (settings.imageMatchMethod) {
          comparisonOpts.method = settings.imageMatchMethod;
        }

        const elOrEls = await compareImages(MATCH_TEMPLATE_MODE, screenshot, template, comparisonOpts);
        const candidates = (Array.isArray(elOrEls) ? elOrEls : [elOrEls]) as OccurrenceResultWithVisualization[];
        for (const el of candidates) {
          matches.push({
            rect: crop ? {...el.rect, x: el.rect.x + crop.x, y: el.rect.y + crop.y} : el.rect,
            score: el.score,
            visualization: el.visualization,
          });
        }
        return candidates.length > 0;
      } catch (err: any) {
        // if compareImages fails, we'll get a specific error, but we should
        // retry, so trap that and just return false to trigger the next round of
        // implicitly waiting. For other errors, throw them to get out of the
        // implicit wait loop
        if (err instanceof NoImageOccurrencesError) {
          return false;
        }
        throw err;
      }
    };

    try {
      await driver.implicitWaitForCondition(performLookup);
    } catch (err: any) {
      // A condition-unmet error means nothing was found in time (handled below); rethrow anything else
      if (!(ConditionUnmetError.is(err) || LEGACY_CONDITION_UNMET_PATTERN.test(err.message))) {
        throw err;
      }
    }
    return {matches, template, pixelScale: matchPixelScale};
  }

  /**
   * Creates image elements for accepted matches and registers them unless this is a staleness check.
   *
   * @returns WebDriver element(s), or the image element itself for a staleness check
   */
  private createImageElements(
    matches: OccurrenceResultWithVisualization[],
    template: Buffer,
    {
      shouldCheckStaleness,
      multiple,
      containerRect,
      getContainerRect,
      pixelScale,
      rectInPixels,
      overflowPolicy,
    }: CreateImageElementsOptions,
  ): Element | Element[] | ImageElement {
    const elements = matches.map(({rect, score, visualization}) => {
      this.log.info(`Image template matched: ${JSON.stringify(rect)}`);
      return new ImageElement({
        template,
        rect,
        score,
        match: visualization ? Buffer.from(visualization, 'base64') : null,
        finder: this,
        log: this.log,
        containerRect,
        getContainerRect,
        pixelScale,
        rectInPixels,
      });
    });

    // if we're just checking staleness, return straightaway so we don't add
    // a new element to the cache. shouldCheckStaleness does not support multiple
    // elements, since it is a purely internal mechanism
    if (shouldCheckStaleness) {
      return elements[0];
    }

    const registeredElements = this.registerImageElements(elements, overflowPolicy);
    return multiple ? registeredElements : registeredElements[0];
  }

  /** Rejects an element that is too big to be cached, since its id could never be resolved */
  private assertFitsCache(imgEl: ImageElement): void {
    const size = this.sizeOf(imgEl);
    if (size > this._maxSizeBytes) {
      throw new errors.UnknownError(
        `The image element takes ${size} bytes, which exceeds the cache size limit ` +
          `of ${this._maxSizeBytes} bytes. Use a smaller template image`,
      );
    }
  }

  /** Approximate memory held by an element; the template is counted per element (conservative) */
  private sizeOf(imgEl: ImageElement): number {
    return Math.max(1, imgEl.template.length + (imgEl.match?.length ?? 0));
  }

  /**
   * Converts a rectangle from device points to the pixels of the given screenshot.
   * The rectangle is returned as is unless the screenshot is a uniformly scaled screen,
   * since extra areas (like system bars) in it are not a change of the pixel density.
   *
   * @returns The rectangle and the pixels per point it was multiplied by, if any
   */
  private async pointsToPixels(
    imgObj: Sharp,
    rect: Rect,
    screenSize: Size,
  ): Promise<{rect: Rect; scale?: ScreenshotScale}> {
    if (screenSize.width < 1 || screenSize.height < 1) {
      return {rect};
    }
    let width: number | undefined;
    let height: number | undefined;
    try {
      ({width, height} = await imgObj.metadata());
    } catch (err) {
      throw invalidScreenshotError(err);
    }
    if (!width || !height) {
      throw invalidScreenshotError();
    }
    const scale = pixelScaleOf({width, height}, screenSize);
    if (!scale) {
      return {rect};
    }
    const {xScale, yScale} = scale;
    return {
      rect: {x: rect.x * xScale, y: rect.y * yScale, width: rect.width * xScale, height: rect.height * yScale},
      scale,
    };
  }

  /**
   * Cuts the screenshot to the part inside the given rectangle.
   *
   * @returns The cropped image and the rectangle that was cut, or `null` when that rectangle is off screen
   */
  private async cropScreenshot(imgObj: Sharp, rect: Rect, size?: Size): Promise<{image: Buffer; rect: Rect} | null> {
    let width = size?.width;
    let height = size?.height;
    if (!width || !height) {
      try {
        ({width, height} = await imgObj.metadata());
      } catch (err) {
        throw invalidScreenshotError(err);
      }
    }
    if (!width || !height) {
      throw invalidScreenshotError();
    }
    // Round outward so a fractional container edge is included.
    const x = Math.max(0, Math.floor(rect.x));
    const y = Math.max(0, Math.floor(rect.y));
    const right = Math.min(width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(height, Math.ceil(rect.y + rect.height));
    if (right <= x || bottom <= y) {
      this.log.debug(`The container rectangle ${JSON.stringify(rect)} is outside of the screenshot ${width}x${height}`);
      return null;
    }
    const cropped = {x, y, width: right - x, height: bottom - y};
    const image = await imgObj
      .extract({left: x, top: y, width: cropped.width, height: cropped.height})
      .png()
      .toBuffer();
    return {image, rect: cropped};
  }
}

/**
 * @returns Screenshot pixels per device point, or `undefined` unless the screenshot is a uniformly scaled screen
 */
function pixelScaleOf(shot: Size, screen: Size): ScreenshotScale | undefined {
  if (screen.width < 1 || screen.height < 1) {
    return undefined;
  }
  const screenAR = screen.width / screen.height;
  const shotAR = shot.width / shot.height;
  if (Math.round(screenAR * FLOAT_PRECISION) !== Math.round(shotAR * FLOAT_PRECISION)) {
    return undefined;
  }
  return {xScale: shot.width / screen.width, yScale: shot.height / screen.height};
}

/**
 * @returns Size of the image, or `null` if it cannot be determined
 */
async function imageSize(image: Buffer): Promise<Size | null> {
  try {
    const {width, height} = await sharp(image).metadata();
    return width && height ? {width, height} : null;
  } catch {
    return null;
  }
}

function invalidScreenshotError(cause?: unknown) {
  return new errors.InvalidElementStateError(
    'Screenshot width/height cannot be determined. Is it a valid image?',
    cause instanceof Error ? cause : undefined,
  );
}

/**
 * Case and surrounding spaces are ignored, as in the drivers. Unknown values mean `truncate`
 * instead of an error, since the driver may support more values than the plugin.
 */
function normalizeOverflowPolicy(value: unknown): ElementsCacheOverflowPolicy {
  return typeof value === 'string' && value.trim().toLowerCase() === 'throw' ? 'throw' : 'truncate';
}
