/*
 * The Athlevo header at the top of every email this server sends: the official AE logo on its white
 * tile (readable on light and dark mail backgrounds) with the name beside it, so an email still
 * reads "Athlevo." when the mail app blocks images.
 */
const LOGO_URL = "https://athlevo.org/assets/pwa/icon-192.png";

export const EMAIL_BRAND_HEADER =
  '<div style="font-size:22px;font-weight:700;margin-bottom:28px">' +
  `<img src="${LOGO_URL}" alt="" width="40" height="40" style="display:inline-block;width:40px;height:40px;border:0;border-radius:9px;vertical-align:middle;margin-right:10px">` +
  '<span style="vertical-align:middle">Athlevo<span style="color:#c0272d">.</span></span></div>';
