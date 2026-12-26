/* The one share image every public page points to. Facebook and Messenger cache
 * by URL: when the picture changes, save it under a new file name and update it
 * here and in index.html, never overwrite the old file. */
export const SOCIAL_IMAGE = {
  url: "https://athlevo.org/assets/social/athlevo-coaching-share-202612b.jpg",
  type: "image/jpeg",
  width: 1200,
  height: 630,
  alt: "Athlevo. Train smarter. Perform better. Personalized running, strength, and nutrition coaching."
};

/* title and description must already be escaped for an HTML attribute. */
export function socialImageTags({ title, description }) {
  return [
    '<meta property="og:image" content="' + SOCIAL_IMAGE.url + '">',
    '<meta property="og:image:type" content="' + SOCIAL_IMAGE.type + '">',
    '<meta property="og:image:width" content="' + SOCIAL_IMAGE.width + '">',
    '<meta property="og:image:height" content="' + SOCIAL_IMAGE.height + '">',
    '<meta property="og:image:alt" content="' + SOCIAL_IMAGE.alt + '">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="' + title + '">',
    '<meta name="twitter:description" content="' + description + '">',
    '<meta name="twitter:image" content="' + SOCIAL_IMAGE.url + '">',
    '<meta name="twitter:image:alt" content="' + SOCIAL_IMAGE.alt + '">'
  ];
}
