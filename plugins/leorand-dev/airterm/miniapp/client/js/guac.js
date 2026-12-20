/**
 * Single import point for the vendored Guacamole renderer.
 *
 * The ESM build is used on purpose: the CommonJS build ends with
 * "module.exports = Guacamole" and throws "module is not defined" when loaded
 * as a classic script in the page.
 */
import Guacamole from '/vendor/guacamole-common.min.js';

export { Guacamole };
export default Guacamole;
