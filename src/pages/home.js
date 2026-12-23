import { clearLoginFailures, getLoginThrottle, isAdminAuthenticated, registerLoginFailure } from '../lib/auth.js';
import { setHomeCacheDimensions } from '../lib/edgeCache.js';
import { escapeHTML, htmlResponse, isSubmissionEnabled, sanitizeImageUrl, sanitizeUrl } from '../lib/utils.js';
import { resolveI18n } from '../lib/i18n.js';
import { canListSite } from '../services/siteService.js';
import { buildSiteIndexJson, getHomeSnapshot, loadHomeDataFromDb } from '../services/homeSnapshotService.js';
import {
  PRIVATE_BOOKMARK_CATEGORY,
  buildClearPrivateBookmarkAccessCookie,
  buildPrivateBookmarkAccessCookie,
  createPrivateBookmarkAccess,
  hasPrivateBookmarkAccess,
  isPrivateBookmarkCategory,
  revokeCurrentPrivateBookmarkAccess,
  verifyPrivateBookmarkPassword,
} from '../services/privateBookmarkService.js';

import { renderPrivateBookmarkUnlockBox, renderPrivateBookmarkPasswordPage } from './home/privateAccess.js';
import { flattenCategories, getAncestorNames, renderCategoryLinks } from './home/categories.js';
import { renderSiteCard, renderGroupedSites, renderDashboardSites, sortSitesForView, renderSortLinks } from './home/siteCard.js';
import { announcementContentHashes, renderAnnouncementModal } from './home/announcement.js';
import { renderFrontAdminModal, renderSubmitModal } from './home/modals.js';
import { frontAdminScript, dragScript } from './home/scripts.js';
import { homeCssVersion } from './home/generated-css.js';
import { homeJsVersion } from './home/asset-versions.js';

export async function renderHomePage(request, env, ctx, dimensions = null) {
  const i18n = resolveI18n(request);
  const { lang, dir, t, th } = i18n;
  const url = new URL(request.url);
  const catalog = dimensions ? dimensions.catalog : (url.searchParams.get('catalog') || '').trim();
  const requestedSort = dimensions ? dimensions.sort : (url.searchParams.get('sort') || '').trim();
  const sortMode = ['hot', 'recent'].includes(requestedSort) ? requestedSort : '';
  const rawTagFilter = dimensions ? dimensions.tag : (url.searchParams.get('tag') || '').trim();
  const isPrivateCatalog = isPrivateBookmarkCategory(catalog);
  const [adminAuthed, visitorPrivateAccess] = await Promise.all([
    isAdminAuthenticated(request, env),
    hasPrivateBookmarkAccess(request, env),
  ]);
  const currentSpaceSlug = '';
  // 管理员直读 D1，保证后台改完立即可见；匿名访客读 KV 快照，避免每次回源都打满 D1 读额度。
  const homeData = adminAuthed
    ? await loadHomeDataFromDb(env)
    : await getHomeSnapshot(env, ctx);
  const { sites, categoryTree, systemSettings } = homeData;

  if (request.method === 'POST') {
    const clonedRequest = request.clone();
    const formData = await clonedRequest.formData();
    if (formData.get('_action') === 'logout-private') {
      await revokeCurrentPrivateBookmarkAccess(request, env);
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/',
          'Set-Cookie': buildClearPrivateBookmarkAccessCookie(),
        },
      });
    }
  }

  if (isPrivateCatalog && !adminAuthed && request.method === 'POST') {
    const throttle = await getLoginThrottle(env, request, { scope: 'private-bookmarks' });
    if (throttle.locked) {
      return renderPrivateBookmarkPasswordPage({ catalog, error: t('passwordError'), i18n });
    }
    const formData = await request.formData();
    const password = formData.get('password') || '';
    const requestedDuration = formData.get('duration') || '12h';
    if (await verifyPrivateBookmarkPassword(env, password)) {
      await clearLoginFailures(env, throttle.key);
      const { token, ttl, duration } = await createPrivateBookmarkAccess(env, { duration: requestedDuration });
      return new Response(null, {
        status: 302,
        headers: {
          Location: `/?catalog=${encodeURIComponent(PRIVATE_BOOKMARK_CATEGORY)}`,
          'Set-Cookie': buildPrivateBookmarkAccessCookie(token, { maxAge: ttl, duration }),
        },
      });
    }

    await registerLoginFailure(env, throttle.key, throttle.count);
    return renderPrivateBookmarkPasswordPage({ catalog, error: t('passwordError'), i18n });
  }

  const privateUnlocked = adminAuthed || visitorPrivateAccess;
  const visibleSites = sites.filter((site) => canListSite(site, { adminAuthed, privateUnlocked }));
  const flatCategories = flattenCategories(categoryTree);
  const categoryNames = flatCategories.map((item) => item.name);
  const knownTags = new Set(visibleSites.flatMap((site) => (Array.isArray(site.tags) ? site.tags : [])));
  setHomeCacheDimensions({
    catalogs: categoryNames,
    tags: [...knownTags],
  });
  const tagFilter = knownTags.has(rawTagFilter) ? rawTagFilter : '';
  const datalistCategoryNames = categoryNames.filter((name) => !isPrivateBookmarkCategory(name));
  const catalogExists = Boolean(catalog && categoryNames.includes(catalog));
  const privateCatalogLocked = catalogExists && isPrivateCatalog && !privateUnlocked;
  const baseCurrentSites = catalogExists
    ? (privateCatalogLocked ? [] : visibleSites.filter((site) => site.catelog === catalog))
    : visibleSites;
  const taggedCurrentSites = tagFilter
    ? baseCurrentSites.filter((site) => Array.isArray(site.tags) && site.tags.includes(tagFilter))
    : baseCurrentSites;
  const canDragSort = adminAuthed && !sortMode && !tagFilter && !privateCatalogLocked;
  const currentSites = sortSitesForView(taggedCurrentSites, sortMode);
  const submissionEnabled = isSubmissionEnabled(env, systemSettings);
  const privateBookmarksVisible = systemSettings.privateBookmarksVisible !== 'false';
  const siteName = systemSettings.siteName || th('appName');
  const siteSubtitle = systemSettings.siteSubtitle || th('heroSubtitle');
  const siteIcon = sanitizeImageUrl(systemSettings.siteIcon) || sanitizeUrl(systemSettings.siteIcon) || '/pwa-icon.svg';
  const footerText = systemSettings.footerText || th('footer');
  const pageBackgroundImage = sanitizeImageUrl(systemSettings.backgroundImage) || '';
  const defaultLayout = ['grid', 'list', 'grouped', 'masonry', 'dashboard'].includes(systemSettings.defaultLayout) ? systemSettings.defaultLayout : 'grid';
  const defaultAccent = ['blue', 'green', 'purple', 'rose', 'amber', 'cyan', 'indigo', 'graphite'].includes(systemSettings.defaultAccent) ? systemSettings.defaultAccent : 'blue';
  const defaultSkin = ['paper', 'starry', 'minimal', 'dark', 'glass', 'dock', 'notion', 'aurora'].includes(systemSettings.defaultSkin) ? systemSettings.defaultSkin : 'paper';
  const defaultDensity = ['compact', 'comfortable', 'spacious'].includes(systemSettings.defaultDensity) ? systemSettings.defaultDensity : 'comfortable';
  const blogVisible = systemSettings.blogVisible !== 'false';
  const blogUrl = sanitizeUrl(systemSettings.blogUrl) || 'https://blog.110995.xyz/';
  const blogLabel = systemSettings.blogLabel || th('visitBlog');

  const announcementEntries = Array.isArray(systemSettings.announcementEntries) ? systemSettings.announcementEntries : [];
  const timelineEntries = Array.isArray(systemSettings.timelineEntries) ? systemSettings.timelineEntries : [];
  // 兼容旧版单条公告：没有公告列表但有旧 Markdown 字段时，合成一条.
  const legacyAnnouncementContent = systemSettings.announcementMarkdown || '';
  const effectiveAnnouncements = announcementEntries.length
    ? announcementEntries
    : (legacyAnnouncementContent
      ? [{
          id: `legacy_${systemSettings.announcementVersion || '1'}`,
          title: systemSettings.announcementTitle || '系统公告',
          date: '',
          tag: '提示',
          content: legacyAnnouncementContent,
        }]
      : []);
  const announcementHashes = announcementContentHashes(effectiveAnnouncements, timelineEntries);
  const announcement = {
    enabled: systemSettings.announcementEnabled === 'true' && effectiveAnnouncements.length > 0,
    visible: effectiveAnnouncements.length > 0 || timelineEntries.length > 0,
    title: systemSettings.announcementTitle || '公告',
    entries: effectiveAnnouncements,
    timeline: timelineEntries,
    version: announcementHashes.version,
    announcementsHash: announcementHashes.announcementsHash,
    timelineHash: announcementHashes.timelineHash,
    showOnce: systemSettings.announcementShowOnce !== 'false',
    buttonText: systemSettings.announcementButtonText || '我知道了',
    autoPopup: systemSettings.announcementEnabled === 'true',
  };

  const allLinkHref = '?';
  const spaceSwitcher = '';

  const categoryLinks = renderCategoryLinks(categoryTree, {
    catalog,
    catalogExists,
    space: currentSpaceSlug,
    expandedNames: new Set(catalogExists ? getAncestorNames(categoryTree, catalog) : []),
    privateUnlocked,
    privateBookmarksVisible,
  });

  const datalistOptions = datalistCategoryNames.map((cat) => `<option value="${escapeHTML(cat)}">`).join('');
  const sortLabel = sortMode === 'hot' ? t('hotBookmarks') : (sortMode === 'recent' ? t('recent') : '');
  const tagLabel = tagFilter ? `#${tagFilter}` : '';
  const heading = privateCatalogLocked
    ? `${PRIVATE_BOOKMARK_CATEGORY} · ${t('locked')}`
    : (catalogExists
      ? `${catalog}${tagLabel ? ` · ${tagLabel}` : ''}${sortLabel ? ` · ${sortLabel}` : ''} · ${t('sitesCount', { count: currentSites.length })}`
      : `${tagLabel || sortLabel || '全部收藏'}${tagLabel && sortLabel ? ` · ${sortLabel}` : ''} · ${t('sitesCount', { count: currentSites.length })}`);
  const sortLinks = renderSortLinks({ catalog, tag: tagFilter, sortMode, space: currentSpaceSlug, disabled: privateCatalogLocked, i18n });
  const siteIndexJson = (!privateUnlocked && homeData.siteIndexJson)
    ? homeData.siteIndexJson
    : buildSiteIndexJson(visibleSites);
  const cardFields = new Map();
  const normalizeCardFields = (site) => {
    let fields = cardFields.get(site);
    if (!fields) {
      fields = { url: sanitizeUrl(site.url), logo: sanitizeImageUrl(site.logo) };
      cardFields.set(site, fields);
    }
    return fields;
  };
  const cardHtmlCache = new Map();
  const renderCard = (site) => {
    let html = cardHtmlCache.get(site);
    if (html === undefined) {
      html = renderSiteCard(site, canDragSort, adminAuthed, i18n, normalizeCardFields(site));
      cardHtmlCache.set(site, html);
    }
    return html;
  };
  const prebuiltPanels = (!adminAuthed && !visitorPrivateAccess && !catalog && !tagFilter && !sortMode && homeData.panels && homeData.panels.lang === lang)
    ? homeData.panels
    : null;
  const gridContent = prebuiltPanels
    ? prebuiltPanels.grid
    : (privateCatalogLocked
      ? renderPrivateBookmarkUnlockBox(catalog, i18n)
      : currentSites.map((site) => renderCard(site)).join(''));
  const groupedContent = prebuiltPanels
    ? prebuiltPanels.grouped
    : (privateCatalogLocked
      ? ''
      : renderGroupedSites(currentSites, adminAuthed, i18n, canDragSort, { hideHead: Boolean(catalog), renderCard }));
  const dashboardContent = prebuiltPanels
    ? prebuiltPanels.dashboard
    : (privateCatalogLocked
      ? ''
      : renderDashboardSites(currentSites, adminAuthed, i18n, normalizeCardFields));

  const response = htmlResponse(`<!DOCTYPE html>
<html lang="${escapeHTML(lang)}" dir="${escapeHTML(dir)}">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escapeHTML(siteName)}</title>
  <meta name="theme-color" content="${escapeHTML(defaultAccent === 'green' ? '#265c44' : (defaultAccent === 'purple' ? '#5b3b8c' : (defaultAccent === 'rose' ? '#9f3758' : (defaultAccent === 'amber' ? '#8a5a16' : (defaultAccent === 'cyan' ? '#0e5a5f' : (defaultAccent === 'indigo' ? '#333f86' : (defaultAccent === 'graphite' ? '#2f3a44' : '#254267')))))))}">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="${escapeHTML(siteName)}">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="${escapeHTML(siteIcon)}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@300;400;500;700&display=swap" rel="stylesheet"/>
  <link rel="icon" href="${escapeHTML(siteIcon)}"/>
  <link rel="alternate icon" href="https://b2.nie.ge/file/b2memos/2026/07/%7BpublicId%7D/navicon.png" type="image/png"/>
  <link rel="stylesheet" href="/static/home.${homeCssVersion}.css"/>
  <link rel="dns-prefetch" href="//www.faviconextractor.com" />
  <link rel="dns-prefetch" href="//a.favicon.im" />  
  <script>
    (function(){try{const root=document.documentElement;const saved=localStorage.getItem('nav:theme');const prefersDark=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;if(saved==='dark'||(!saved&&prefersDark)){root.classList.add('dark')}var defaultAccent='${escapeHTML(defaultAccent)}',defaultLayout='${escapeHTML(defaultLayout)}',defaultBg='${pageBackgroundImage ? 'image' : 'soft'}';root.dataset.accent=localStorage.getItem('nav:accent')||defaultAccent;root.dataset.density=localStorage.getItem('nav:density')||'${escapeHTML(defaultDensity)}';root.dataset.bg=localStorage.getItem('nav:bg')||defaultBg;root.dataset.view=localStorage.getItem('nav:view')||'detail';root.dataset.layout=localStorage.getItem('nav:layout')||defaultLayout;root.dataset.skin=localStorage.getItem('nav:skin')||'${escapeHTML(defaultSkin)}';var bgImage=localStorage.getItem('nav:bgImage')||'${escapeHTML(pageBackgroundImage)}';if(bgImage)document.documentElement.style.setProperty('--nav-bg-image','url('+bgImage+')');var now=new Date(),m=now.getMonth()+1,d=now.getDate();var festival='';if(m===1&&d<=3)festival='newyear';else if(m===2&&d===14)festival='valentine';else if(m===12&&(d>=24&&d<=25))festival='christmas';else if(m===10&&d===31)festival='halloween';else if(m===5&&d>=1&&d<=3)festival='labor';root.dataset.festival=festival}catch(e){}})();
  </script>
</head>
<body class="nav-shell">
  <header class="nav-topbar">
    <button type="button" id="sidebarToggle" class="nav-icon-btn nav-open-sidebar" aria-label="打开分类">☰</button>
    <button type="button" id="expandSidebar" class="nav-icon-btn nav-expand-sidebar" title="展开分类">☰</button>
    <a href="/" class="nav-brand">${escapeHTML(siteName)}</a>
    <div class="nav-search">
      <svg class="nav-search-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/></svg>
      <input id="searchInput" type="search" placeholder="搜索书签…" autocomplete="off" enterkeyhint="search">
      <kbd>⌘K</kbd>
      <div id="searchHistoryBox" class="nav-search-history hidden">
        <div class="nav-search-history-head">
          <span>最近搜索</span>
          <button type="button" id="clearSearchHistory">清空</button>
        </div>
        <div id="searchHistoryList"></div>
      </div>
    </div>
    <div class="nav-top-actions">
      ${submissionEnabled ? `<button type="button" id="addSiteBtnSidebar" class="nav-icon-btn nav-top-add" title="${th('addBookmark')}" aria-label="${th('addBookmark')}">+</button>` : ''}
      ${announcement.visible ? `<button type="button" id="announcementBell" class="nav-icon-btn announcement-bell" title="公告" aria-label="查看公告" aria-haspopup="dialog" aria-controls="announcementModal">📢<span id="announcementBellDot" class="announcement-bell-dot hidden" aria-hidden="true"></span></button>` : ''}
      <button type="button" id="themeToggle" class="nav-icon-btn" title="切换深色/浅色" aria-label="切换深色/浅色模式">🌙</button>
      <button type="button" id="floatingAiToggle" class="nav-icon-btn" title="${th('aiAssistant')}" aria-expanded="false" aria-controls="floatingAiPanel">AI</button>
      <div class="nav-more">
        <button type="button" id="navMoreToggle" class="nav-icon-btn" title="更多" aria-expanded="false" aria-controls="navMoreMenu">⋯</button>
        <div id="navMoreMenu" class="nav-more-menu hidden">
          <button type="button" id="floatingThemeToggle" class="nav-more-item" title="${th('themeSettings')}" aria-expanded="false" aria-controls="floatingThemePanel"><span class="nav-more-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></span>${th('themeSettings')}</button>
          <button type="button" id="navMoreAi" class="nav-more-item nav-more-ai"><span class="nav-more-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="7" width="16" height="11" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01"/></svg></span>${th('aiAssistant')}</button>
          ${blogVisible && blogUrl ? `<a href="${escapeHTML(blogUrl)}" target="_blank" rel="noopener noreferrer" class="nav-more-item"><span class="nav-more-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 0-3 3V4z"/><path d="M8 7h8M8 11h8M8 15h5"/></svg></span>${escapeHTML(blogLabel)}</a>` : ''}
          <a href="/admin" target="_blank" class="nav-more-item"><span class="nav-more-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.3.7.9 1.2 1.6 1.3H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></span>${th('adminPanel')}${adminAuthed ? '<span class="nav-admin-dot" title="管理员已认证"></span>' : ''}</a>
          ${visitorPrivateAccess && !adminAuthed ? `<form method="post" action="/" class="nav-more-form"><input type="hidden" name="_action" value="logout-private"><button type="submit" class="nav-more-item"><span class="nav-more-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg></span>${th('exitPrivate')}</button></form>` : ''}
        </div>
        <div id="floatingThemePanel" class="theme-studio floating-theme-panel hidden" role="dialog" aria-labelledby="themeStudioTitle">
          <div class="theme-studio-head">
            <div>
              <h3 id="themeStudioTitle">${th('themeSettings')}</h3>
              <p>选一套气质，再微调颜色和排版</p>
            </div>
            <div class="theme-studio-head-actions">
              <button type="button" id="resetThemePrefs" class="theme-studio-reset">${th('reset')}</button>
              <button type="button" id="closeThemePanel" class="theme-studio-cancel">取消</button>
            </div>
          </div>
          <div class="theme-studio-body">
            <section class="theme-studio-block">
              <div class="theme-studio-label">皮肤</div>
              <div class="theme-skin-grid" id="themePresetGroup">
                <button type="button" class="theme-preset-btn theme-skin" data-preset="paper" title="纸感：暖底、圆角磁贴">
                  <span class="theme-skin-preview tsp-paper" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">纸感</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="starry" title="星空：夜空底、玻璃卡">
                  <span class="theme-skin-preview tsp-starry" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">星空</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="minimal" title="极简：白底细线、列表">
                  <span class="theme-skin-preview tsp-minimal" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards tsp-list"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">极简</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="dark" title="暗黑：炭黑、高对比">
                  <span class="theme-skin-preview tsp-dark" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">暗黑</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="glass" title="玻璃：雾面、宽松">
                  <span class="theme-skin-preview tsp-glass" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">玻璃</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="dock" title="Dock：大图标宫格">
                  <span class="theme-skin-preview tsp-dock" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards tsp-icons"><i></i><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">Dock</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="notion" title="Notion：纸纹、左边线">
                  <span class="theme-skin-preview tsp-notion" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards tsp-list"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">Notion</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="aurora" title="极光：薄荷紫渐变、光晕卡片">
                  <span class="theme-skin-preview tsp-aurora" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">极光</span>
                </button>
                <button type="button" class="theme-preset-btn theme-skin" data-preset="liquid" title="液态玻璃：流动光晕、高光折射">
                  <span class="theme-skin-preview tsp-liquid" aria-hidden="true"><span class="tsp-bar"></span><span class="tsp-body"><span class="tsp-side"></span><span class="tsp-cards"><i></i><i></i><i></i></span></span></span>
                  <span class="theme-skin-name">液态</span>
                </button>
              </div>
            </section>
            <section class="theme-studio-block">
              <div class="theme-studio-label">${th('themeColor')}</div>
              <div class="theme-swatch-row" data-theme-group="accent">
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#254267" data-theme-key="accent" data-theme-value="blue" title="星空蓝"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#3c976d" data-theme-key="accent" data-theme-value="green" title="森林绿"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#8b5cf6" data-theme-key="accent" data-theme-value="purple" title="暮光紫"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#e0527d" data-theme-key="accent" data-theme-value="rose" title="蔷薇红"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#d97706" data-theme-key="accent" data-theme-value="amber" title="琥珀金"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#14a08a" data-theme-key="accent" data-theme-value="cyan" title="青碧"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#6366f1" data-theme-key="accent" data-theme-value="indigo" title="黛蓝"></button>
                <button type="button" class="theme-choice theme-swatch" style="--swatch:#64748b" data-theme-key="accent" data-theme-value="graphite" title="石墨"></button>
              </div>
            </section>
            <section class="theme-studio-block">
              <div class="theme-studio-row">
                <div class="theme-studio-label">${th('density')}</div>
                <div class="theme-chip-row" data-theme-group="density">
                  <button type="button" class="theme-chip" data-theme-key="density" data-theme-value="compact">${th('compact')}</button>
                  <button type="button" class="theme-chip" data-theme-key="density" data-theme-value="comfortable">${th('comfortable')}</button>
                  <button type="button" class="theme-chip" data-theme-key="density" data-theme-value="spacious">${th('spacious')}</button>
                </div>
              </div>
              <div class="theme-studio-row">
                <div class="theme-studio-label">${th('bgStyle')}</div>
                <div class="theme-chip-row" data-theme-group="bg">
                  <button type="button" class="theme-chip" data-theme-key="bg" data-theme-value="plain">${th('plain')}</button>
                  <button type="button" class="theme-chip" data-theme-key="bg" data-theme-value="soft">${th('soft')}</button>
                  <button type="button" class="theme-chip" data-theme-key="bg" data-theme-value="gradient">${th('gradient')}</button>
                  <button type="button" class="theme-chip" data-theme-key="bg" data-theme-value="paper">${th('paper')}</button>
                  <button type="button" class="theme-chip" data-theme-key="bg" data-theme-value="image">图片</button>
                </div>
              </div>
              <div id="bgImageUrlBox" class="theme-bg-url hidden">
                <input id="bgImageUrlInput" type="url" placeholder="粘贴背景图片 URL">
              </div>
              <div class="theme-studio-row">
                <div class="theme-studio-label">${th('viewMode')}</div>
                <div class="theme-chip-row" data-theme-group="view">
                  <button type="button" class="theme-chip" data-theme-key="view" data-theme-value="detail">${th('detail')}</button>
                  <button type="button" class="theme-chip" data-theme-key="view" data-theme-value="minimal">${th('minimal')}</button>
                </div>
              </div>
              <div class="theme-studio-row">
                <div class="theme-studio-label">${th('homeLayout')}</div>
                <div class="theme-chip-row" data-theme-group="layout">
                  <button type="button" class="theme-chip" data-theme-key="layout" data-theme-value="grid">卡片</button>
                  <button type="button" class="theme-chip" data-theme-key="layout" data-theme-value="list">列表</button>
                  <button type="button" class="theme-chip" data-theme-key="layout" data-theme-value="grouped">分组</button>
                  <button type="button" class="theme-chip" data-theme-key="layout" data-theme-value="masonry">瀑布</button>
                  <button type="button" class="theme-chip" data-theme-key="layout" data-theme-value="dashboard">概览</button>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  </header>
  <div id="mobileOverlay" class="mobile-overlay"></div>
  <aside id="sidebar" class="nav-sidebar mobile-sidebar">
    ${spaceSwitcher}
    <div class="nav-cat-list" id="categoryList">
      <div class="nav-all-row">
        <a href="${escapeHTML(allLinkHref)}" class="category-all-button category-link">${th('all')}</a>
        <button id="collapseSidebar" class="nav-icon-btn nav-collapse-sidebar" title="收起分类">‹</button>
        <button id="closeSidebar" class="nav-icon-btn nav-close-sidebar" aria-label="关闭分类">×</button>
      </div>
      ${categoryLinks}
    </div>
  </aside>

  <main class="nav-main main-content">
    <section class="nav-workspace">
      <div id="myUsageSection" class="nav-usage hidden">
        <div class="usage-card" data-usage="favorites">
          <div class="usage-card-head">
            <h3>收藏</h3>
            <button type="button" data-usage-clear="favorites">清空</button>
          </div>
          <div data-usage-list="favorites" class="usage-chip-row"></div>
          <p class="usage-empty">悬停书签点星号即可收藏</p>
        </div>
        <div class="usage-card" data-usage="recent">
          <div class="usage-card-head">
            <h3>最近</h3>
            <button type="button" data-usage-clear="recent">清空</button>
          </div>
          <div data-usage-list="recent" class="usage-chip-row"></div>
          <p class="usage-empty">访问后会出现在这里</p>
        </div>
      </div>
      <div class="nav-toolbar">
        <h2 id="listHeading">${escapeHTML(heading)}</h2>
        <div class="nav-toolbar-actions">
          ${sortLinks}
          ${canDragSort ? `<button id="saveOrderBtn" class="nav-save-order" disabled title="${th('adminSortMode')}">${th('saveDragSort')}</button>` : ''}
        </div>
      </div>
      <div id="sitesPanel" class="nav-sites">
        <div id="layoutGridPanel" class="layout-panel active">
          <div id="sitesGrid" class="site-tile-grid">
            ${gridContent}
          </div>
        </div>
        <div id="layoutGroupedPanel" class="layout-panel">
          ${privateCatalogLocked ? renderPrivateBookmarkUnlockBox(catalog, i18n) : groupedContent}
        </div>
        <div id="layoutDashboardPanel" class="layout-panel">
          ${privateCatalogLocked ? renderPrivateBookmarkUnlockBox(catalog, i18n) : dashboardContent}
        </div>
      </div>
    </section>
    <footer class="nav-footer">© ${new Date().getFullYear()} ${escapeHTML(siteName)} · ${escapeHTML(footerText)}</footer>
  </main>

  <div class="fixed bottom-5 right-5 z-[70] flex flex-col items-end gap-3 floating-actions">
    <div id="floatingAiPanel" class="floating-ai-panel hidden w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-primary-100/60 bg-white/95 shadow-2xl">
      <div class="flex items-start justify-between gap-2 border-b border-primary-100/60 px-4 py-3">
        <div class="min-w-0 flex-1">
          <h3 class="text-sm font-semibold text-gray-900">AI 小助理</h3>
          <p class="text-xs text-gray-500">站内优先 · 支持时间/统计与联网</p>
        </div>
        <div class="flex flex-shrink-0 items-center gap-1">
          <button type="button" id="toggleAiWebSearch" class="ai-web-toggle" aria-pressed="false" title="联网搜索：允许 AI 参考站外信息"><span aria-hidden="true">🌐</span> 联网</button>
          <button type="button" id="toggleAiFullscreen" class="whitespace-nowrap rounded-full px-2 py-1 text-xs text-gray-500 hover:bg-primary-50" aria-label="全屏显示 AI 小助理" title="全屏显示">全屏</button>
          <button type="button" id="closeAiPanel" class="rounded-full px-2 py-1 text-gray-500 hover:bg-primary-50" aria-label="关闭 AI 小助理">×</button>
        </div>
      </div>
      <div id="aiChatBody" class="ai-chat-body space-y-3 p-4">
        <div class="ai-message assistant">你好，我是本站 AI 小助理。我可以帮你找书签、说清某个网站放在哪个分类，也能直接回答“今天星期几”“本站有多少书签”；需要站外信息时，打开右上角「联网」再问我就好。</div>
      </div>
      <div id="aiQuickAsk" class="flex flex-wrap gap-1.5 px-4 pb-1">
        <button type="button" class="ai-quick-chip" data-ask="今天星期几">今天星期几</button>
        <button type="button" class="ai-quick-chip" data-ask="本站一共有多少书签">本站有多少书签</button>
        <button type="button" class="ai-quick-chip" data-ask="访问最多的书签">访问最多的书签</button>
        <button type="button" class="ai-quick-chip" data-ask="帮我找设计相关的书签">找设计书签</button>
      </div>
      <form id="aiChatForm" class="border-t border-primary-100/60 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
        <div class="flex gap-2">
          <input id="aiChatInput" class="min-w-0 flex-1 rounded-xl border border-primary-100 px-3 py-2 text-sm outline-none focus:border-primary-300" placeholder="输入你想找的书签或问题..." autocomplete="off">
          <button id="aiSendBtn" type="submit" class="rounded-xl bg-primary-600 px-4 py-2 text-sm font-medium text-white">发送</button>
        </div>
        <p class="mt-2 text-[11px] text-gray-500">未配置模型时也会用本地检索与实时计算回答；开启「联网」后站外信息会单独标注来源。</p>
      </form>
    </div>
    <button type="button" id="backToTopBtn" class="nav-backtop hidden" title="${th('backToTop')}" aria-label="${th('backToTop')}">↑</button>
  </div>

  ${submissionEnabled ? renderSubmitModal(datalistOptions) : ''}
  ${adminAuthed ? renderFrontAdminModal(datalistOptions, i18n) : ''}
  ${announcement.visible ? renderAnnouncementModal(announcement) : ''}

<script>
window.__SITE_INDEX__ = ${siteIndexJson};
window.__NAV_CONFIG__ = {autoPopup:${announcement.autoPopup ? 'true' : 'false'},accent:${JSON.stringify(defaultAccent)},density:${JSON.stringify(defaultDensity)},bg:${JSON.stringify(pageBackgroundImage ? 'image' : 'soft')},layout:${JSON.stringify(defaultLayout)},skin:${JSON.stringify(defaultSkin)}};
</script>
${adminAuthed ? `<script>window.__NAV_ADMIN_BOOT__=function(){${frontAdminScript()}${canDragSort ? dragScript(i18n) : ''}}</script>` : ''}
<script src="/static/home.${homeJsVersion}.js" defer></script>
</body>
</html>`);
  response.headers.set('X-Render', prebuiltPanels ? 'PREBUILT' : 'LIVE');
  return response;
}

