import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {node, fs, util} from '@appium/support';

const THIS_PLUGIN_DIR = node.getModuleRootSync(
  '@appium/universal-xml-plugin',
  fileURLToPath(import.meta.url),
)!;
const FIXTURES_DIR = path.join(THIS_PLUGIN_DIR, 'test', 'fixtures');

export const FIXTURES = {
  XML_IOS: 'ios.xml',
  XML_IOS_TRANSFORMED: 'ios-transformed.xml',
  XML_IOS_TRANSFORMED_INDEX_PATH: 'ios-transformed-path.xml',
  XML_IOS_EDGE: 'ios-edge.xml',
  XML_IOS_EDGE_TRANSFORMED: 'ios-transformed-edge.xml',
  XML_IOS_SIBLINGS: 'ios-siblings.xml',
  XML_IOS_SIBLINGS_TRANSFORMED: 'ios-siblings-transformed.xml',
  XML_ANDROID: 'android.xml',
  XML_ANDROID_TRANSFORMED: 'android-transformed.xml',
  XML_ANDROID_TRANSFORMED_INDEX_PATH: 'android-transformed-path.xml',
  XML_ANDROID_SIBLINGS: 'android-siblings.xml',
  XML_ANDROID_SIBLINGS_TRANSFORMED: 'android-siblings-transformed.xml',
  XML_ANDROID_NESTED: 'android-nested.xml',
  XML_ANDROID_NESTED_TRANSFORMED: 'android-nested-transformed.xml',
  XML_ANDROID_HIDDEN_SIBLINGS: 'android-hidden-siblings.xml',
  XML_WEBVIEW: 'web-view.xml',
} as const;

export const readFixture = util.memoize(
  async (name: (typeof FIXTURES)[keyof typeof FIXTURES]): Promise<string> =>
    (await fs.readFile(path.resolve(FIXTURES_DIR, name), 'utf8')).trim(),
);
