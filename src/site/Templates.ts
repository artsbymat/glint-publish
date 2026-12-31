export const cssTemplate = `/* Glint site styles. Remove the comment marks around any example to enable it.
   Save, then select glint.css in Publish changes. Values are examples only. */

:root {
  /* --color-background: #fdf6e3; */ /* Background */
  /* --color-border: #e0dcc7; */ /* Borders */
  /* --color-text-muted: #829181; */ /* Muted text */
  /* --color-text: #5c6a72; */ /* Body text */
  /* --color-heading: #3d484d; */ /* Headings */
  /* --color-accent: #3a94c5; */ /* Links */
  /* --color-accent-hover: #35a77c; */ /* Hover */
  /* --color-highlight: #3a94c524; */ /* Selection */
  /* --color-mark: #dfa00066; */ /* Marked text */
}

:root[saved-theme="dark"] {
  /* --color-background: #2d353b; */ /* Background */
  /* --color-border: #475258; */ /* Borders */
  /* --color-text-muted: #859289; */ /* Muted text */
  /* --color-text: #d3c6aa; */ /* Body text */
  /* --color-heading: #d3c6aa; */ /* Headings */
  /* --color-accent: #7fbbb3; */ /* Links */
  /* --color-accent-hover: #83c092; */ /* Hover */
  /* --color-highlight: #7fbbb324; */ /* Selection */
  /* --color-mark: #dbbc7f66; */ /* Marked text */
}

/* Fonts and component variables. Use fonts available on your site. */
:root {
  /* --titleFont: system-ui, sans-serif; */
  /* --headerFont: system-ui, sans-serif; */
  /* --bodyFont: system-ui, sans-serif; */
  /* --codeFont: ui-monospace, monospace; */
  /* --background-primary: var(--light); */
  /* --background-primary-alt: var(--light); */
  /* --background-secondary: var(--lightgray); */
  /* --background-secondary-alt: var(--lightgray); */
  /* --background-modifier-border: var(--lightgray); */
  /* --background-modifier-border-hover: var(--gray); */
  /* --background-modifier-border-focus: var(--secondary); */
  /* --text-normal: var(--darkgray); */
  /* --text-muted: var(--gray); */
  /* --text-faint: var(--gray); */
  /* --text-accent: var(--secondary); */
  /* --text-accent-hover: var(--tertiary); */
  /* --text-on-accent: var(--light); */
  /* --text-on-accent-inverted: var(--dark); */
  /* --text-highlight-bg: var(--textHighlight); */
  /* --interactive-normal: var(--light); */
  /* --interactive-hover: var(--lightgray); */
  /* --interactive-accent: var(--secondary); */
  /* --interactive-accent-hover: var(--tertiary); */
  /* --color-base-00: var(--light); */
  /* --color-base-05: var(--light); */
  /* --color-base-10: var(--light); */
  /* --color-base-20: var(--lightgray); */
  /* --color-base-25: var(--lightgray); */
  /* --color-base-30: var(--lightgray); */
  /* --color-base-35: var(--lightgray); */
  /* --color-base-40: var(--gray); */
  /* --color-base-50: var(--gray); */
  /* --color-base-60: var(--gray); */
  /* --color-base-70: var(--darkgray); */
  /* --color-base-100: var(--dark); */
  /* --font-text: var(--bodyFont); */
  /* --font-monospace: var(--codeFont); */
  /* --font-interface: system-ui; */
  /* --nav-item-color: var(--darkgray); */
  /* --nav-item-color-hover: var(--dark); */
  /* --nav-item-color-active: var(--secondary); */
  /* --nav-item-background-hover: var(--lightgray); */
  /* --nav-item-background-active: var(--highlight); */
  /* --tag-background: var(--highlight); */
  /* --tag-color: var(--secondary); */
  /* --tag-background-hover: var(--lightgray); */
  /* --icon-color: var(--darkgray); */
  /* --icon-color-hover: var(--dark); */
  /* --icon-color-active: var(--secondary); */
  /* --divider-color: var(--lightgray); */
  /* --link-color: var(--secondary); */
  /* --link-color-hover: var(--tertiary); */
  /* --accent-h: 200; */
  /* --accent-s: 56%; */
  /* --accent-l: 50%; */
}

/* Article and navigation examples */
/* article h2 { margin-top: 2em; } */
/* article p { font-size: 1.05rem; line-height: 1.75; } */
/* article a { text-underline-offset: 0.2em; } */
/* a.tag-link { border-radius: 1em; } */
/* .sidebar .explorer { font-size: 0.95rem; } */
/* article pre { padding: 1rem; } */
/* article .callout { border-radius: 8px; } */
/* article table { border-collapse: collapse; } */
/* article img, article video, article iframe { max-width: 100%; } */
/* footer { font-size: 0.9rem; } */
/* @media (max-width: 800px) { article h1 { font-size: 1.8rem; } } */
`;

export const jsTemplate = `// Glint runs this module on your published site, never in the vault.
// Select glint.js in Publish changes after saving. Do not include secrets.
// Glint fires nav on the initial render and after internal navigation.
function updatePage() {
  // const article = document.querySelector("article");
  // if (article) article.classList.add("custom-article");
}

document.addEventListener("nav", updatePage);
`;
