import {logger, util} from '@appium/support';
import type {ActionSequence, AppiumLogger, Element, ExternalDriver, Rect} from '@appium/types';
import {errors} from 'appium/driver.js';

import {
  DEFAULT_SETTINGS,
  IMAGE_EL_TAP_STRATEGY_W3C,
  IMAGE_ELEMENT_PREFIX,
  IMAGE_STRATEGY,
  IMAGE_TAP_STRATEGIES,
} from './constants.js';
import type {Dimension, FindByImageOptions, ImageSettings, Position, ScreenshotScale} from './types.js';

const TAP_DURATION_MS = 125;

/** The part of the finder that an image element needs to re-check itself and to look up nested elements */
export interface ImageFinder {
  findByImage(
    template: Buffer,
    driver: ExternalDriver,
    opts?: FindByImageOptions,
  ): Promise<Element | Element[] | ImageElement>;
}

/**
 * Options for creating an ImageElement
 */
export interface ImageElementOpts {
  /** the logger to write the element messages to */
  log?: AppiumLogger;
  /** the image which was used to find this ImageElement */
  template: Buffer;
  /** bounds of matched image element */
  rect: Rect;
  /** The similarity score as a float number in range [0.0, 1.0]. 1.0 is the highest
   * score (means both images are totally equal). */
  score: number;
  /** the image which has matched marks. Defaults to null. */
  match?: Buffer | null;
  /** the finder we can use to re-check stale elements */
  finder?: ImageFinder | null;
  /** The bounding rectangle to limit the search in (screenshot coordinates) */
  containerRect?: Rect | null;
  /** Resolves the bounds of a native container in device points */
  getContainerRect?: (() => Promise<Rect>) | null;
  /** Screenshot pixels per device point, if known */
  pixelScale?: ScreenshotScale | null;
  /** Whether `rect` is in screenshot pixels (otherwise in normalized device points) */
  rectInPixels?: boolean;
}

/**
 * Representation of an "image element", which is simply a set of coordinates
 * and methods that can be used on that set of coordinates via the driver
 */
export class ImageElement {
  readonly template: Buffer;
  private readonly log: AppiumLogger;
  rect: Rect;
  readonly id: string;
  readonly match: Buffer | null;
  readonly score: number;
  readonly finder: ImageFinder | null;
  containerRect: Rect | null;
  readonly getContainerRect: (() => Promise<Rect>) | null;
  pixelScale: ScreenshotScale | null;
  rectInPixels: boolean;

  constructor({
    log = logger.getLogger('ImageElement'),
    template,
    rect,
    score,
    match = null,
    finder = null,
    containerRect = null,
    getContainerRect = null,
    pixelScale = null,
    rectInPixels = false,
  }: ImageElementOpts) {
    this.log = log;
    this.template = template;
    this.rect = rect;
    this.id = `${IMAGE_ELEMENT_PREFIX}${util.uuidV4()}`;
    this.match = match;
    this.score = score;
    this.finder = finder;
    this.containerRect = containerRect;
    this.getContainerRect = getContainerRect;
    this.pixelScale = pixelScale;
    this.rectInPixels = rectInPixels;
  }

  /**
   * @returns bounds of the element in device points, as exposed to clients.
   * `rect` stays in screenshot pixels, since nested lookups crop the screenshot with it.
   */
  get deviceRect(): Rect {
    const {xScale, yScale} = (this.rectInPixels && this.pixelScale) || {xScale: 1, yScale: 1};
    return {
      x: this.rect.x / xScale,
      y: this.rect.y / yScale,
      width: this.rect.width / xScale,
      height: this.rect.height / yScale,
    };
  }

  /**
   * @returns dimension of element in device points
   */
  get size(): Dimension {
    const {width, height} = this.deviceRect;
    return {width, height};
  }

  /**
   * @returns coordinates of top-left corner of element in device points
   */
  get location(): Position {
    const {x, y} = this.deviceRect;
    return {x, y};
  }

  /**
   * @returns coordinates of center of element in device points, as expected by actions
   */
  get center(): Position {
    const {x, y, width, height} = this.deviceRect;
    return {x: x + width / 2, y: y + height / 2};
  }

  /**
   * @returns the base64-encoded original image used for matching
   */
  get originalImage(): string {
    return this.template.toString('base64');
  }

  /**
   * @returns the base64-encoded image which has matched marks
   */
  get matchedImage(): string | null {
    return this.match?.toString('base64') ?? null;
  }

  /**
   * Handle various Appium commands that involve an image element
   *
   * @param driver - the driver to use for commands
   * @param cmd - the name of the driver command
   * @param imgEl - image element object
   * @param args - Rest of arguments for executeScripts
   *
   * @returns the result of running a command
   */
  static async execute(driver: ExternalDriver, imgEl: ImageElement, cmd: string, ...args: any[]): Promise<any> {
    switch (cmd) {
      case 'click':
        return await imgEl.click(driver);
      case 'findElementFromElement':
        return await imgEl.find(false, driver, ...args);
      case 'findElementsFromElement':
        return await imgEl.find(true, driver, ...args);
      case 'elementDisplayed':
        return true;
      case 'getSize':
        return imgEl.size;
      case 'getLocation':
      case 'getLocationInView':
        return imgEl.location;
      case 'getElementRect':
        return imgEl.deviceRect;
      case 'getElementScreenshot':
        return imgEl.originalImage;
      case 'getAttribute':
        // /session/:sessionId/element/:elementId/attribute/:name
        // /session/:sessionId/element/:elementId/attribute/visual should return the visual data
        // e.g. ["content-desc","appium-image-element-xxxxx","xxxxx"], ["visual","appium-image-element-xxxxx","xxxxx"]
        switch (args[0]) {
          case 'visual':
            return imgEl.matchedImage;
          case 'score':
            return imgEl.score;
          default:
            throw new errors.NotYetImplementedError();
        }
      default:
        throw new errors.NotYetImplementedError();
    }
  }

  /**
   * @returns this image element as a WebElement
   */
  asElement(): Element {
    return util.wrapElement(this.id);
  }

  /**
   * @param other - an ImageElement to compare with this one
   *
   * @returns whether the other element and this one have the same properties
   */
  equals(other: ImageElement): boolean {
    return (
      this.rect.x === other.rect.x &&
      this.rect.y === other.rect.y &&
      this.rect.width === other.rect.width &&
      this.rect.height === other.rect.height
    );
  }

  /**
   * Use a driver to tap the screen at the center of this ImageElement's
   * position
   *
   * @param driver - driver for calling actions with
   */
  async click(driver: ExternalDriver): Promise<void> {
    // before we click we need to make sure the element is actually still there
    // where we expect it to be
    const settings: ImageSettings = {...DEFAULT_SETTINGS, ...driver.settings.getSettings()};
    const {
      autoUpdateImageElementPosition: updatePos,
      checkForImageElementStaleness,
      imageElementTapStrategy,
    } = settings;

    // validate tap strategy
    if (!IMAGE_TAP_STRATEGIES.includes(imageElementTapStrategy)) {
      throw new Error(
        `Incorrect imageElementTapStrategy setting ` +
          `'${imageElementTapStrategy}'. Must be one of ` +
          JSON.stringify(IMAGE_TAP_STRATEGIES),
      );
    }

    let newImgEl: ImageElement | undefined;
    if (checkForImageElementStaleness || updatePos) {
      this.log.info('Checking image element for staleness before clicking');
      try {
        if (!this.finder) {
          throw new errors.StaleElementReferenceError();
        }
        newImgEl = (await this.finder.findByImage(this.template, driver, {
          shouldCheckStaleness: true,
          // Set ignoreDefaultImageTemplateScale because this.template is device screenshot based image
          // managed inside Appium after finidng image by template which managed by a user
          ignoreDefaultImageTemplateScale: true,
          containerRect: this.containerRect,
          getContainerRect: this.getContainerRect,
          pixelScale: this.pixelScale,
          containerRectInPixels: this.rectInPixels,
        })) as ImageElement;
      } catch {
        throw new errors.StaleElementReferenceError();
      }

      if (!this.equals(newImgEl)) {
        this.log.warn(
          `When trying to click on an image element, the image changed ` +
            `position from where it was originally found. It is now at ` +
            `${JSON.stringify(newImgEl.rect)} and was originally at ` +
            `${JSON.stringify(this.rect)}.`,
        );
        if (updatePos) {
          this.log.warn('Click will proceed at new coordinates');
          this.rect = {...newImgEl.rect};
          this.pixelScale = newImgEl.pixelScale;
          this.rectInPixels = newImgEl.rectInPixels;
          // the crop is kept in the same units as the rect
          this.containerRect = newImgEl.containerRect;
        } else {
          this.log.warn(
            'Click will take place at original coordinates. If you ' +
              'would like Appium to automatically click the new ' +
              "coordinates, set the 'autoUpdateImageElementPosition' " +
              'setting to true',
          );
        }
      }
    }

    const {x, y} = this.center;
    this.log.info(`Will tap on image element at coordinate [${x}, ${y}]`);

    if (imageElementTapStrategy === IMAGE_EL_TAP_STRATEGY_W3C) {
      // set up a W3C action to click on the image by position
      this.log.info('Will tap using W3C actions');
      const action: ActionSequence = {
        type: 'pointer',
        id: 'mouse',
        parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', x, y, duration: 0},
          {type: 'pointerDown', button: 0},
          {type: 'pause', duration: TAP_DURATION_MS},
          {type: 'pointerUp', button: 0},
        ],
      };

      // check if the driver has the appropriate performActions method
      if ('performActions' in driver && typeof driver.performActions === 'function') {
        return await driver.performActions([action]);
      }

      // if not, warn and fall back to the other method
      this.log.warn('Driver does not seem to implement W3C actions, falling back ' + 'to TouchActions');
    }

    // if the w3c strategy was not requested, do the only other option (mjsonwp
    // touch actions)
    this.log.info('Will tap using MJSONWP TouchActions');
    const action = {
      action: 'tap',
      options: {x, y},
    };

    if ('performTouch' in driver && typeof driver.performTouch === 'function') {
      return await driver.performTouch([action]);
    }

    throw new Error(
      "Driver did not implement the 'performTouch' command. " +
        'For drivers to support finding image elements, they ' +
        "should support 'performTouch' and 'performActions'",
    );
  }

  /**
   * Perform lookup of image element(s) inside of the current element
   *
   * @param multiple - Whether to lookup multiple elements
   * @param driver - The driver to use for commands
   * @param args - Rest of arguments for executeScripts
   * @returns WebDriver element with a special id prefix
   */
  async find(multiple: boolean, driver: ExternalDriver, ...args: any[]): Promise<Element | Element[] | ImageElement> {
    const [strategy, selector] = args;
    if (strategy !== IMAGE_STRATEGY) {
      throw new errors.InvalidSelectorError(`Lookup strategies other than '${IMAGE_STRATEGY}' are not supported`);
    }
    if (!this.finder) {
      throw new Error('Finder is not available');
    }
    return await this.finder.findByImage(Buffer.from(selector, 'base64'), driver, {
      multiple,
      containerRect: this.rect,
      pixelScale: this.pixelScale,
      containerRectInPixels: this.rectInPixels,
    });
  }
}
