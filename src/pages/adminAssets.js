import { adminHtml } from './admin/html.js';
import { adminCss } from './admin/styles.js';
import { adminJs } from './admin/scripts/index.js';
import { adminHtmlVersion, adminCssVersion, adminJsVersion } from './admin/asset-versions.js';
import { homeCss, homeCssVersion } from './home/generated-css.js';
import { homeClientScript } from './home/client.js';
import { homeJsVersion } from './home/asset-versions.js';

const ADMIN_ASSETS = {
  'admin.html': { content: adminHtml, type: 'text/html; charset=utf-8', version: adminHtmlVersion },
  'admin.css': { content: adminCss, type: 'text/css; charset=utf-8', version: adminCssVersion },
  'admin.js': { content: adminJs, type: 'application/javascript; charset=utf-8', version: adminJsVersion },
  'home.css': { content: homeCss, type: 'text/css; charset=utf-8', version: homeCssVersion },
  'home.js': { content: homeClientScript, type: 'application/javascript; charset=utf-8', version: homeJsVersion },
};

export function getAdminAsset(filePath) {
  return ADMIN_ASSETS[filePath] || null;
}

export function getHomeAssetByExtension(extension) {
  return ADMIN_ASSETS[`home.${extension}`] || null;
}
