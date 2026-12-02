// @ts-check

/**
 * What every skin's render.js must export. The EVE skin is the reference:
 * a new skin exports the same functions with the same signatures.
 * @typedef {typeof import('../skins/eve/render.js')} Skin
 */

/** @type {readonly (keyof Skin)[]} */
const REQUIRED = [
  'renderMessage',
  'renderSystemLine',
  'createRosterRow',
  'updateRosterRow',
  'showAvatar',
];

/**
 * Loads a skin's stylesheet and code. `name` must come from pickSkin, which
 * only returns listed skins, so it is safe to use in these paths.
 * Rejects if either file fails to load or the code is missing a function,
 * so a broken skin fails loudly instead of drawing a blank overlay.
 * @param {string} name
 * @returns {Promise<Skin>}
 */
export async function loadSkin(name) {
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  // Relative to the page (overlay/index.html)
  stylesheet.href = `./skins/${name}/skin.css`;
  const styled = new Promise((resolve, reject) => {
    stylesheet.onload = resolve;
    stylesheet.onerror = () =>
      reject(new Error(`Skin "${name}": skin.css failed to load`));
  });
  document.head.append(stylesheet);
  document.documentElement.dataset.skin = name;

  // Relative to this module (overlay/core/)
  const [code] = await Promise.all([
    import(`../skins/${name}/render.js`),
    styled,
  ]);
  for (const fn of REQUIRED) {
    if (typeof code[fn] !== 'function') {
      throw new Error(`Skin "${name}" is missing ${fn}()`);
    }
  }
  return /** @type {Skin} */ (code);
}
