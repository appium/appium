import assert from 'node:assert/strict';
import path from 'node:path';
import {describe, it, before} from 'node:test';
import {fileURLToPath} from 'node:url';

import {fs, node} from '@appium/support';
import sharp from 'sharp';

import {
  getImageOccurrence,
  getImagesMatches,
  getImagesSimilarity,
  InvalidArgumentError,
  NoImageOccurrencesError,
} from '../../lib/index.js';
import type {Point, Rect} from '../../lib/types.js';

const FIXTURES_ROOT = path.resolve(
  node.getModuleRootSync('@appium/opencv', fileURLToPath(import.meta.url))!,
  'test',
  'e2e',
  'images',
);

function assertRectContainsPoints(rect: Rect, points: Point[]): void {
  for (const point of points) {
    assert.ok(
      point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height,
      `point (${point.x}, ${point.y}) is outside ${JSON.stringify(rect)}`,
    );
  }
}

describe('OpenCV helpers', {timeout: 120000}, () => {
  let imgFixture: Buffer;
  let fullImage: Buffer;
  let partialImage: Buffer;
  let originalImage: Buffer;
  let changedImage: Buffer;
  let rotatedImage: Buffer;
  let numberImage: Buffer;

  before(async function () {
    const imagePath = path.resolve(FIXTURES_ROOT, 'full-image.b64');
    imgFixture = Buffer.from(await fs.readFile(imagePath, 'binary'), 'base64');
    fullImage = await fs.readFile(path.resolve(FIXTURES_ROOT, 'findwaldo.jpg'));
    partialImage = await fs.readFile(path.resolve(FIXTURES_ROOT, 'waldo.jpg'));
    originalImage = await fs.readFile(path.resolve(FIXTURES_ROOT, 'cc1.png'));
    changedImage = await fs.readFile(path.resolve(FIXTURES_ROOT, 'cc2.png'));
    numberImage = await fs.readFile(path.resolve(FIXTURES_ROOT, 'number5.png'));
    rotatedImage = await fs.readFile(path.resolve(FIXTURES_ROOT, 'cc_rotated.png'));
  });

  describe('getImagesMatches', function () {
    it('should calculate the number of matches between two images', async function () {
      for (const detectorName of ['AKAZE', 'ORB'] as const) {
        const {count, totalCount} = await getImagesMatches(fullImage!, fullImage!, {detectorName});
        assert.ok(count > 0);
        assert.strictEqual(totalCount, count);
      }
    });

    it('should visualize matches between two images', async function () {
      const {visualization} = await getImagesMatches(fullImage!, fullImage!, {
        visualize: true,
      });
      assert.ok(visualization!.length > 0);
    });

    it('should visualize matches between two images and apply goodMatchesFactor', async function () {
      const {visualization, points1, rect1, points2, rect2} = await getImagesMatches(rotatedImage!, originalImage!, {
        visualize: true,
        matchFunc: 'BruteForceHamming',
        goodMatchesFactor: 40,
      });
      assert.ok(visualization!.length > 0);
      assert.ok(points1.length > 4);
      assert.ok(rect1.x > 0);
      assert.ok(rect1.y > 0);
      assert.ok(rect1.width > 0);
      assert.ok(rect1.height > 0);
      assert.ok(points2.length > 4);
      assert.ok(rect2.x > 0);
      assert.ok(rect2.y > 0);
      assert.ok(rect2.width > 0);
      assert.ok(rect2.height > 0);
      assertRectContainsPoints(rect1, points1);
      assertRectContainsPoints(rect2, points2);
    });
  });

  describe('getImagesSimilarity', function () {
    it('should calculate the similarity score between two images', async function () {
      const {score} = await getImagesSimilarity(imgFixture!, imgFixture!);
      assert.ok(score > 0);
    });

    it('should visualize the similarity between two images', async function () {
      const {visualization} = await getImagesSimilarity(originalImage!, changedImage!, {
        visualize: true,
      });
      assert.ok(visualization!.length > 0);
    });
  });

  describe('getImageOccurrence', function () {
    it('should calculate the partial image position in the full image', async function () {
      const {rect, score} = await getImageOccurrence(fullImage!, partialImage!);
      assert.ok(rect.x > 0);
      assert.ok(rect.y > 0);
      assert.ok(rect.width > 0);
      assert.ok(rect.height > 0);
      assert.ok(score > 0);
    });

    it('should reject matches that fall below a threshold', async function () {
      await assert.rejects(
        getImageOccurrence(fullImage!, partialImage!, {
          threshold: 1.0,
        }),
        (err: unknown) => err instanceof NoImageOccurrencesError && /threshold/.test((err as Error).message),
      );
    });

    it('should reject an unsupported matching method as an invalid argument', async function () {
      await assert.rejects(
        getImageOccurrence(fullImage!, partialImage!, {method: 'UNKNOWN' as any}),
        (err: unknown) => err instanceof InvalidArgumentError && !(err instanceof NoImageOccurrencesError),
      );
    });

    it('should visualize the partial image position in the full image', async function () {
      const {visualization} = await getImageOccurrence(fullImage!, partialImage!, {
        visualize: true,
      });
      assert.ok(visualization!.length > 0);
    });

    describe('multiple', function () {
      it('should return matches in the full image', async function () {
        const {multiple} = await getImageOccurrence(originalImage!, numberImage!, {
          threshold: 0.8,
          multiple: true,
        });
        assert.strictEqual(multiple!.length, 3);

        for (const result of multiple!) {
          assert.ok(result.rect.x > 0);
          assert.ok(result.rect.y > 0);
          assert.ok(result.rect.width > 0);
          assert.ok(result.rect.height > 0);
          assert.ok(result.score > 0);
        }
      });

      it('should reject matches that fall below a threshold', async function () {
        const {multiple} = await getImageOccurrence(originalImage!, numberImage!, {
          threshold: 1.0,
          multiple: true,
        });
        assert.strictEqual(multiple!.length, 1);
      });

      it('should return the best of the neighbour matches, ordered from top to bottom', async function () {
        const icon = await sharp(
          Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60">
              <rect width="60" height="60" fill="#eee"/>
              <circle cx="30" cy="30" r="22" fill="#1565c0"/>
            </svg>`,
          ),
        )
          .png()
          .toBuffer();
        // the upper icon is a bit different, so the best score belongs to the lower one
        const upperIcon = await sharp(icon).modulate({brightness: 1.3}).toBuffer();
        const screen = await sharp({create: {width: 400, height: 320, channels: 3, background: '#eee'}})
          .composite([
            {input: upperIcon, left: 250, top: 80},
            {input: icon, left: 100, top: 200},
          ])
          .png()
          .toBuffer();

        const {multiple, rect} = await getImageOccurrence(screen, icon, {threshold: 0.9, multiple: true});

        assert.deepEqual(
          multiple!.map((match) => match.rect),
          [
            {x: 250, y: 80, width: 60, height: 60},
            {x: 100, y: 200, width: 60, height: 60},
          ],
        );
        assert.deepEqual(rect, multiple![0].rect);
      });

      it('should visualize the partial image position in the full image', async function () {
        const {multiple} = await getImageOccurrence(originalImage!, numberImage!, {
          visualize: true,
          multiple: true,
        });

        for (const result of multiple!) {
          assert.ok(result.visualization!.length > 0);
        }
      });
    });
  });
});
