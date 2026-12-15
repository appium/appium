export {compareImages} from './compare.js';
export {
  DEFAULT_FIX_IMAGE_TEMPLATE_SCALE,
  DEFAULT_MATCH_THRESHOLD,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATE_IMAGE_SCALE,
  GET_SIMILARITY_MODE,
  IMAGE_STRATEGY,
  IMAGE_ELEMENT_PREFIX,
  IMAGE_EL_TAP_STRATEGY_W3C,
  IMAGE_EL_TAP_STRATEGY_MJSONWP,
  IMAGE_TAP_STRATEGIES,
  MATCH_FEATURES_MODE,
  MATCH_TEMPLATE_MODE,
} from './constants.js';
export {ImageElementFinder} from './finder.js';
export {ImageElement} from './image-element.js';
export type {ImageElementOpts, ImageFinder} from './image-element.js';
export {getImgElFromArgs, ImageElementPlugin} from './plugin.js';
export type * from './types.js';
