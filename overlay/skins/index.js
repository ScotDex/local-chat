// @ts-check

/**
 * Every skin the overlay can load, by folder name under skins/. The first is
 * the default. Adding a skin = adding its folder and one line here.
 * @type {readonly string[]}
 */
export const SKINS = ['eve'];

export const DEFAULT_SKIN = 'eve';

/**
 * The skin a URL asks for, or the default if it names one we don't have.
 * The result is safe to use in an import path: it is always one of SKINS.
 * @param {string | null} requested
 * @returns {string}
 */
export function pickSkin(requested) {
  const id = (requested ?? '').trim().toLowerCase();
  return SKINS.includes(id) ? id : DEFAULT_SKIN;
}
