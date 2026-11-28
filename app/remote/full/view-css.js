// The stylesheets the full remote's views need (D49; REMOTE-FULL §4.12), relative to the build's root, each with the
// attribute the view that links it looks for (views/v6/perform.js loadV6Css `data-v6-css`, edit.js loadV6EditCss
// `data-v6-edit-css`, chart.js linkCss `data-chart-css` / `data-v6-chart-css`), plus the base sheets main.js's
// index.html links (styles.css is in remote/full/index.html). Its own module so main.js can warm them (preload.js)
// before views.js loads; test/unit/remote/full-views.test.mjs checks the hrefs against the views' own constants.
export const VIEW_CSS = Object.freeze([
  ['styles.css', 'data-rf-base-css'],
  ['js/views/edit/styles-edit-v2.css', 'data-rf-ev2-css'],
  ['js/views/components/eq-keyboard.css', 'data-rf-eqk-css'],
  ['styles-v6.css', 'data-v6-css'],
  ['styles-v6-edit.css', 'data-v6-edit-css'],
  ['styles-chart.css', 'data-chart-css'],
  ['styles-v6-chart.css', 'data-v6-chart-css'],
]);
