/**
 * Memory Map - Instagram Stories 調没入型アルバムツアー再生モジュール
 * 2秒のアルバムタイトルカード、2階建て進捗バー、Ken Burns 効果、
 * すりガラス情報カード、常時追従ミニ地図、長押し一時停止、ライトボックスを提供します。
 * 絵文字は一切使用せず、洗練されたインライン SVG アイコンで構成します。
 */

import L from 'leaflet';
import './tour-player.css';

const INTRO_DURATION_MS = 2000;
const SINGLE_SPOT_DURATION_MS = 5000;
const MULTI_PHOTO_DURATION_MS = 3000;
const MAX_TOUR_PHOTOS_FIVE_PLUS = 3;
const HOLD_PAUSE_DELAY_MS = 200;
const SPEED_STEPS = [1.0, 1.5, 2.0];

// インライン SVG アイコン定義（絵文字排除）
const ICONS = {
  play: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>`,
  pause: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>`,
  close: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
  chevronLeft: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>`,
  chevronRight: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>`,
  calendar: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`,
  photos: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`,
  replay: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>`
};

// ツアー状態管理
let tourContainer = null;
let stageEl = null;
let currentMemories = [];
let albumDisplayName = '旅の記録';
let mapInstance = null;

let phase = 'idle'; // 'idle' | 'intro' | 'playing' | 'outro'
let currentSpotIndex = 0;
let currentPhotoIndex = 0;
let isPlaying = false;
let isHoldPaused = false;
let isLightboxOpen = false;
let wasPlayingBeforeLightbox = false;
let speedIndex = 0;
let playbackSpeed = SPEED_STEPS[0];

// タイマー & アニメーションループ
let elapsedMs = 0;
let lastFrameTs = null;
let rafId = null;
let introTimer = null;
let holdTimer = null;
let tourSessionId = 0;

// 写真クロスフェード & Ken Burns 状態
let activePhotoLayer = 0;
let kbToggle = false;

// ミニ地図インスタンス関連
let miniMap = null;
let miniMapRouteGroup = null;
let miniMapCurrentMarker = null;
let miniMapResizeObserver = null;
let miniMapRouteAbortController = null;
let miniMapTargetZoom = 12;

// ツアー内ライトボックス状態
let lightboxPhotos = [];
let lightboxIndex = 0;

/**
 * HTMLエスケープ
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * スポットの全写真URL配列を取得
 * @param {Object} mem
 * @returns {Array<string>}
 */
function getAllSpotPhotos(mem) {
  if (!mem || !Array.isArray(mem.imageUrls)) return [];
  return mem.imageUrls.filter(url => typeof url === 'string' && url.trim().length > 0);
}

/**
 * ツアーで表示する写真配列を取得（5枚以上の場合は最初の3枚まで）
 * @param {Object} mem
 * @returns {Array<string>}
 */
function getTourSpotPhotos(mem) {
  const all = getAllSpotPhotos(mem);
  return all.length >= 5 ? all.slice(0, MAX_TOUR_PHOTOS_FIVE_PLUS) : all;
}

/**
 * 現在スポットの1ステップあたりの再生時間 (ms)
 * @param {Object} mem
 * @returns {number}
 */
function getStepDurationMs(mem) {
  return getTourSpotPhotos(mem).length > 1
    ? MULTI_PHOTO_DURATION_MS
    : SINGLE_SPOT_DURATION_MS;
}

/**
 * アルバム名タイトルを決定
 * @param {Array<Object>} memories
 * @returns {string}
 */
function resolveAlbumTitle(memories) {
  const names = new Set(
    memories
      .map(m => (m.album || '').trim())
      .filter(Boolean)
  );
  if (names.size === 1) {
    return [...names][0];
  }
  return '旅の記録';
}

/**
 * アルバムカバー写真URLを取得
 * @param {Array<Object>} memories
 * @param {string} albumTitle
 * @returns {string|null}
 */
function resolveAlbumCover(memories, albumTitle) {
  if (albumTitle && albumTitle !== '旅の記録') {
    try {
      const stored = localStorage.getItem('memory_album_cover_' + encodeURIComponent(albumTitle));
      if (stored) return stored;
    } catch (_) {}
  }

  for (const m of memories) {
    if (m.albumCoverPhoto) return m.albumCoverPhoto;
    if (m.coverPhoto) return m.coverPhoto;
  }

  for (const m of memories) {
    const photos = getAllSpotPhotos(m);
    if (photos.length > 0) return photos[0];
  }
  return null;
}

/**
 * 日付を日本語形式に整形
 * @param {string|number|Date} rawDate
 * @returns {string}
 */
function formatDisplayDate(rawDate) {
  if (!rawDate) return '';
  const dt = new Date(rawDate);
  if (isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日`;
}

/**
 * 思い出配列の期間文字列を生成
 * @param {Array<Object>} memories
 * @returns {string}
 */
function formatDateRange(memories) {
  const times = memories
    .map(m => new Date(m.datetime || m.timestamp || 0).getTime())
    .filter(t => !isNaN(t) && t > 0)
    .sort((a, b) => a - b);

  if (times.length === 0) return '';
  const fmt = (ts) => {
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}.${mm}.${dd}`;
  };
  const first = fmt(times[0]);
  const last = fmt(times[times.length - 1]);
  return first === last ? first : `${first} - ${last}`;
}

/**
 * DOM要素を生成し、イベントをバインド
 */
function createTourDOM() {
  if (document.getElementById('tour-player-container')) {
    tourContainer = document.getElementById('tour-player-container');
    stageEl = document.getElementById('tour-stage');
    return;
  }

  const html = `
    <div id="tour-player-container" class="tour-overlay hidden" role="dialog" aria-modal="true" aria-label="旅のツアー再生">
      <!-- ぼかし背景（PC横画面用） -->
      <div class="tour-ambient-bg" aria-hidden="true">
        <img id="tour-ambient-img" class="tour-ambient-img" src="" alt="" />
      </div>

      <!-- ステージコンテナ -->
      <div id="tour-stage" class="tour-stage">
        <!-- 全面写真 & Ken Burns レイヤー（クロスフェード用2枚） -->
        <div class="tour-photo-stage">
          <img id="tour-photo-layer-0" class="tour-photo-img" src="" alt="思い出の写真" draggable="false" />
          <img id="tour-photo-layer-1" class="tour-photo-img" src="" alt="思い出の写真" draggable="false" />
        </div>

        <div class="tour-scrim-top" aria-hidden="true"></div>
        <div class="tour-scrim-bottom" aria-hidden="true"></div>

        <!-- 上部 2階建て進捗バー & ヘッダー -->
        <div class="tour-top-chrome">
          <div class="tour-progress-wrapper">
            <div id="tour-spot-progress-bar" class="tour-spot-progress-bar" aria-label="スポット進行状況"></div>
            <div id="tour-photo-progress-bar" class="tour-photo-progress-bar" aria-label="写真の進行状況"></div>
          </div>
          <div class="tour-header-row">
            <div class="tour-header-left">
              <span id="tour-counter" class="tour-counter-pill">1 / 1</span>
              <span id="tour-album-label" class="tour-album-label"></span>
            </div>
            <button id="tour-photo-badge" class="tour-photo-badge hidden" type="button" title="写真を拡大表示">
              ${ICONS.photos}
              <span id="tour-photo-badge-text">写真 1 / 1</span>
              <span id="tour-photo-extra-hint" class="tour-photo-extra-hint hidden"></span>
              <span id="tour-photo-dots" class="tour-photo-dots"></span>
            </button>
          </div>
        </div>

        <!-- 長押し一時停止インジケーター -->
        <div class="tour-hold-indicator" aria-hidden="true">一時停止中</div>

        <!-- スポット名（画面内の1か所のみに表示） -->
        <div class="tour-spot-title-wrap">
          <h2 id="tour-spot-title" class="tour-spot-title"></h2>
        </div>

        <!-- 左右端タップ・ホバー矢印・中央タップ領域 -->
        <div id="tour-tap-layer" class="tour-tap-layer">
          <div class="tour-tap-zone left" data-zone="left" aria-label="前へ">
            <div class="tour-edge-chevron" aria-hidden="true">${ICONS.chevronLeft}</div>
          </div>
          <div class="tour-tap-zone center" data-zone="center" aria-label="写真を拡大表示"></div>
          <div class="tour-tap-zone right" data-zone="right" aria-label="次へ">
            <div class="tour-edge-chevron" aria-hidden="true">${ICONS.chevronRight}</div>
          </div>
        </div>

        <!-- 下部: 操作ボタン群（中央） + すりガラス情報カード（左） & ミニ地図（右） -->
        <div class="tour-bottom-stack">
          <div id="tour-controls" class="tour-controls">
            <button id="btn-tour-play-pause" class="tour-round-btn" type="button" title="再生 / 一時停止 (Space)" aria-label="再生または一時停止">
              ${ICONS.pause}
            </button>
            <button id="btn-tour-speed" class="tour-speed-pill" type="button" title="再生速度を切り替え" aria-label="再生速度">
              1.0x
            </button>
            <button id="btn-tour-close" class="tour-round-btn close-btn" type="button" title="閉じる (Esc)" aria-label="ツアーを閉じる">
              ${ICONS.close}
            </button>
          </div>

          <div class="tour-bottom-row">
            <div id="tour-info-card" class="tour-info-card">
              <div id="tour-info-date" class="tour-info-date">
                ${ICONS.calendar}
                <span id="tour-info-date-text"></span>
              </div>
              <p id="tour-info-diary" class="tour-info-diary"></p>
              <div id="tour-info-tags" class="tour-info-tags"></div>
            </div>

            <div id="tour-minimap-card" class="tour-minimap-card" aria-label="旅のルートミニ地図">
              <div id="tour-minimap" class="tour-minimap"></div>
            </div>
          </div>
        </div>

        <!-- 開始時タイトルカード（2秒表示） -->
        <div id="tour-intro-card" class="tour-story-card hidden">
          <img id="tour-intro-bg" class="tour-story-card-bg" src="" alt="" />
          <button id="btn-tour-intro-close" class="tour-round-btn close-btn tour-card-close-corner" type="button" title="閉じる (Esc)" aria-label="ツアーを閉じる">
            ${ICONS.close}
          </button>
          <div class="tour-story-card-content">
            <span class="tour-card-eyebrow">ALBUM TOUR</span>
            <h2 id="tour-intro-title" class="tour-card-title"></h2>
            <div id="tour-intro-meta" class="tour-card-meta"></div>
          </div>
        </div>

        <!-- 終了カード -->
        <div id="tour-outro-card" class="tour-story-card hidden">
          <img id="tour-outro-bg" class="tour-story-card-bg" src="" alt="" />
          <button id="btn-tour-outro-close-corner" class="tour-round-btn close-btn tour-card-close-corner" type="button" title="閉じる (Esc)" aria-label="ツアーを閉じる">
            ${ICONS.close}
          </button>
          <div class="tour-story-card-content">
            <span class="tour-card-eyebrow">TOUR COMPLETE</span>
            <h2 id="tour-outro-title" class="tour-card-title"></h2>
            <div id="tour-outro-meta" class="tour-card-meta"></div>
            <div class="tour-outro-actions">
              <button id="btn-tour-replay" class="tour-outro-btn primary" type="button">
                ${ICONS.replay}
                <span>もう一度見る</span>
              </button>
              <button id="btn-tour-outro-close" class="tour-outro-btn secondary" type="button">
                ${ICONS.close}
                <span>閉じる</span>
              </button>
            </div>
          </div>
        </div>

        <!-- ツアー内ライトボックス（見出しは「写真 n / N」のみ） -->
        <div id="tour-lightbox" class="tour-lightbox hidden" role="dialog" aria-modal="true" aria-label="写真拡大表示">
          <div class="tour-lightbox-top">
            <span id="tour-lightbox-heading" class="tour-lightbox-heading">写真 1 / 1</span>
            <button id="btn-tour-lightbox-close" class="tour-round-btn close-btn" type="button" title="閉じる (Esc)" aria-label="拡大表示を閉じる">
              ${ICONS.close}
            </button>
          </div>
          <div id="tour-lightbox-body" class="tour-lightbox-body">
            <button id="btn-tour-lightbox-prev" class="tour-lightbox-nav prev" type="button" aria-label="前の写真">
              ${ICONS.chevronLeft}
            </button>
            <img id="tour-lightbox-img" class="tour-lightbox-img" src="" alt="拡大写真" draggable="false" />
            <button id="btn-tour-lightbox-next" class="tour-lightbox-nav next" type="button" aria-label="次の写真">
              ${ICONS.chevronRight}
            </button>
          </div>
          <div id="tour-lightbox-dots" class="tour-lightbox-dots"></div>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);
  tourContainer = document.getElementById('tour-player-container');
  stageEl = document.getElementById('tour-stage');
  bindEvents();
}

/**
 * イベントリスナー設定
 */
function bindEvents() {
  // コントロールボタン
  document.getElementById('btn-tour-play-pause')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePlayPause();
  });

  document.getElementById('btn-tour-speed')?.addEventListener('click', (e) => {
    e.stopPropagation();
    cyclePlaybackSpeed();
  });

  document.getElementById('btn-tour-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stopTour();
  });

  document.getElementById('btn-tour-intro-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stopTour();
  });

  document.getElementById('btn-tour-outro-close-corner')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stopTour();
  });

  document.getElementById('btn-tour-outro-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stopTour();
  });

  document.getElementById('btn-tour-replay')?.addEventListener('click', (e) => {
    e.stopPropagation();
    restartFromBeginning();
  });

  // 右上の写真バッジクリックで拡大ライトボックスを開く
  document.getElementById('tour-photo-badge')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const mem = currentMemories[currentSpotIndex];
    if (getAllSpotPhotos(mem).length > 0) {
      openTourLightbox(currentPhotoIndex);
    }
  });

  // 下部要素上の操作が背景タップゾーンへ伝播しないようガード
  ['tour-controls', 'tour-info-card', 'tour-minimap-card', 'tour-photo-badge'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('pointerup', (e) => e.stopPropagation());
  });

  // 左右端タップ・中央写真タップ・長押し一時停止
  const tapLayer = document.getElementById('tour-tap-layer');
  if (tapLayer) {
    let activePointerId = null;
    let pointerStartX = 0;
    let pointerStartY = 0;
    let activeZone = null;
    let pointerMoved = false;
    let didTriggerHold = false;

    tapLayer.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    tapLayer.addEventListener('pointerdown', (e) => {
      if (phase !== 'playing' || isLightboxOpen) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      const zoneEl = e.target.closest('.tour-tap-zone');
      if (!zoneEl) return;

      activePointerId = e.pointerId;
      pointerStartX = e.clientX;
      pointerStartY = e.clientY;
      activeZone = zoneEl.dataset.zone || 'center';
      pointerMoved = false;
      didTriggerHold = false;

      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }

      holdTimer = setTimeout(() => {
        didTriggerHold = true;
        setHoldPaused(true);
      }, HOLD_PAUSE_DELAY_MS);
    });

    tapLayer.addEventListener('pointermove', (e) => {
      if (activePointerId !== e.pointerId) return;
      const dx = Math.abs(e.clientX - pointerStartX);
      const dy = Math.abs(e.clientY - pointerStartY);
      if (dx > 12 || dy > 12) {
        pointerMoved = true;
        if (holdTimer) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
      }
    });

    const handlePointerFinish = (e, isCancel = false) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;

      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }

      if (didTriggerHold) {
        didTriggerHold = false;
        setHoldPaused(false);
        return;
      }

      if (isCancel || pointerMoved || phase !== 'playing' || isLightboxOpen) {
        return;
      }

      if (activeZone === 'left') {
        goPrev();
      } else if (activeZone === 'right') {
        goNext(false);
      } else if (activeZone === 'center') {
        const mem = currentMemories[currentSpotIndex];
        if (getAllSpotPhotos(mem).length > 0) {
          openTourLightbox(currentPhotoIndex);
        }
      }
    };

    tapLayer.addEventListener('pointerup', (e) => handlePointerFinish(e, false));
    tapLayer.addEventListener('pointercancel', (e) => handlePointerFinish(e, true));
  }

  // ライトボックス操作
  document.getElementById('btn-tour-lightbox-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTourLightbox();
  });
  document.getElementById('btn-tour-lightbox-prev')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stepTourLightbox(-1);
  });
  document.getElementById('btn-tour-lightbox-next')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stepTourLightbox(1);
  });

  // ライトボックス背景クリック & スワイプ対応
  const lbBody = document.getElementById('tour-lightbox-body');
  if (lbBody) {
    let lbStartX = 0;
    let lbPointerDown = false;
    lbBody.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.tour-lightbox-nav')) return;
      lbPointerDown = true;
      lbStartX = e.clientX;
    });
    lbBody.addEventListener('pointerup', (e) => {
      if (!lbPointerDown) return;
      lbPointerDown = false;
      const dx = e.clientX - lbStartX;
      if (Math.abs(dx) > 40 && lightboxPhotos.length > 1) {
        stepTourLightbox(dx < 0 ? 1 : -1);
      } else if (e.target === lbBody) {
        closeTourLightbox();
      }
    });
  }

  // キーボード操作
  document.addEventListener('keydown', (e) => {
    if (!tourContainer || tourContainer.classList.contains('hidden')) return;

    if (isLightboxOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeTourLightbox();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepTourLightbox(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepTourLightbox(-1);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      stopTour();
    } else if (phase === 'playing') {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext(false);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlayPause();
      }
    }
  });
}

/* ==========================================================================
   2階建て進捗バー制御
   ========================================================================== */

/**
 * 太いスポット進行バー（上段）を構築
 * @param {number} count
 */
function buildSpotProgressSegments(count) {
  const bar = document.getElementById('tour-spot-progress-bar');
  if (!bar) return;

  let gap = '4px';
  if (count > 140) gap = '0.5px';
  else if (count > 80) gap = '1px';
  else if (count > 40) gap = '1.5px';
  else if (count > 15) gap = '2.5px';
  bar.style.gap = gap;

  const frags = [];
  for (let i = 0; i < count; i++) {
    frags.push('<div class="tour-spot-seg"><div class="tour-seg-fill"></div></div>');
  }
  bar.innerHTML = frags.join('');
}

/**
 * 細い写真サブバー（下段）を構築
 * @param {number} photoCount
 */
function buildPhotoProgressSegments(photoCount) {
  const bar = document.getElementById('tour-photo-progress-bar');
  if (!bar) return;
  const total = Math.max(1, photoCount);
  const frags = [];
  for (let i = 0; i < total; i++) {
    frags.push('<div class="tour-photo-seg"><div class="tour-seg-fill"></div></div>');
  }
  bar.innerHTML = frags.join('');
}

/**
 * 2階建て進捗バーの塗り幅を更新
 * @param {number} photoFraction 0..1
 */
function updateProgressBars(photoFraction) {
  const mem = currentMemories[currentSpotIndex];
  const tourPhotos = getTourSpotPhotos(mem);
  const totalPhotosInSpot = Math.max(1, tourPhotos.length);
  const clampedFraction = Math.max(0, Math.min(1, photoFraction));

  // 上段: スポット単位の太いバー（現在スポットは内包写真全体の進み具合に連動）
  const spotBar = document.getElementById('tour-spot-progress-bar');
  if (spotBar) {
    const fills = spotBar.querySelectorAll('.tour-seg-fill');
    const currentSpotRatio = (currentPhotoIndex + clampedFraction) / totalPhotosInSpot;
    fills.forEach((fill, idx) => {
      let scale = 0;
      if (idx < currentSpotIndex) scale = 1;
      else if (idx === currentSpotIndex) scale = currentSpotRatio;
      fill.style.transform = `scaleX(${scale})`;
    });
  }

  // 下段: 現在スポット内写真の細いサブバー
  const photoBar = document.getElementById('tour-photo-progress-bar');
  if (photoBar) {
    const fills = photoBar.querySelectorAll('.tour-seg-fill');
    fills.forEach((fill, idx) => {
      let scale = 0;
      if (idx < currentPhotoIndex) scale = 1;
      else if (idx === currentPhotoIndex) scale = clampedFraction;
      fill.style.transform = `scaleX(${scale})`;
    });
  }
}

/* ==========================================================================
   描画（スポット固定情報 と 写真切替 を明確に分離）
   ========================================================================== */

/**
 * スポット固有のメタ情報（タイトル・下部カード・サブバー・ミニ地図）を更新
 * 同一スポット内の写真切替時には呼ばない。
 * @param {number} spotIdx
 */
function renderSpotMeta(spotIdx) {
  const mem = currentMemories[spotIdx];
  if (!mem) return;

  // 1. カウンター（「1 / 20」形式）とアルバム名
  const counterEl = document.getElementById('tour-counter');
  if (counterEl) {
    counterEl.textContent = `${spotIdx + 1} / ${currentMemories.length}`;
  }
  const albumLabelEl = document.getElementById('tour-album-label');
  if (albumLabelEl) {
    albumLabelEl.textContent = (mem.album || '').trim() || albumDisplayName;
  }

  // 2. スポット名（画面内の1か所のみ）
  const titleEl = document.getElementById('tour-spot-title');
  if (titleEl) {
    titleEl.textContent = (mem.title || '').trim() || '無題の思い出';
  }

  // 3. 下部すりガラスカード（日付・メモ・タグのみ。スポット名は一切入れない）
  const infoCardEl = document.getElementById('tour-info-card');
  const dateWrapEl = document.getElementById('tour-info-date');
  const dateTextEl = document.getElementById('tour-info-date-text');
  const diaryEl = document.getElementById('tour-info-diary');
  const tagsEl = document.getElementById('tour-info-tags');

  const dateStr = formatDisplayDate(mem.datetime || mem.timestamp);
  const diaryStr = (mem.diary || '').trim();
  const tagsArr = Array.isArray(mem.tags)
    ? mem.tags.map(t => String(t).trim()).filter(Boolean)
    : [];

  if (dateWrapEl && dateTextEl) {
    if (dateStr) {
      dateTextEl.textContent = dateStr;
      dateWrapEl.classList.remove('hidden');
    } else {
      dateTextEl.textContent = '';
      dateWrapEl.classList.add('hidden');
    }
  }

  if (diaryEl) {
    if (diaryStr) {
      diaryEl.textContent = diaryStr;
      diaryEl.classList.remove('hidden');
    } else {
      diaryEl.textContent = '';
      diaryEl.classList.add('hidden');
    }
  }

  if (tagsEl) {
    if (tagsArr.length > 0) {
      tagsEl.innerHTML = tagsArr.map(t => `<span class="tour-info-tag">#${escapeHtml(t)}</span>`).join('');
      tagsEl.classList.remove('hidden');
    } else {
      tagsEl.innerHTML = '';
      tagsEl.classList.add('hidden');
    }
  }

  if (infoCardEl) {
    const hasAnyInfo = Boolean(dateStr || diaryStr || tagsArr.length > 0);
    infoCardEl.classList.toggle('hidden', !hasAnyInfo);
  }

  // 4. 細い写真サブバーの再構築
  const tourPhotos = getTourSpotPhotos(mem);
  buildPhotoProgressSegments(tourPhotos.length);

  // 5. ミニ地図の現在地更新 & 背後の本地図追従
  updateMiniMapToSpot(mem);
  if (mapInstance && typeof mem.lat === 'number' && typeof mem.lng === 'number' && !isNaN(mem.lat) && !isNaN(mem.lng)) {
    try {
      mapInstance.setView([mem.lat, mem.lng], Math.max(mapInstance.getZoom() || 13, 13), { animate: false });
    } catch (_) {}
  }
}

/**
 * 現在の写真のみを切り替え（Ken Burns 効果 + 右上バッジ・ドット更新 + タイマー初期化）
 * @param {number} spotIdx
 * @param {number} photoIdx
 */
function renderPhoto(spotIdx, photoIdx) {
  const mem = currentMemories[spotIdx];
  if (!mem) return;

  const allPhotos = getAllSpotPhotos(mem);
  const tourPhotos = getTourSpotPhotos(mem);
  const safePhotoIdx = tourPhotos.length > 0
    ? Math.max(0, Math.min(photoIdx, tourPhotos.length - 1))
    : 0;
  currentPhotoIndex = safePhotoIdx;

  // 1. 右上の「写真 n / N」バッジとドット
  const badgeEl = document.getElementById('tour-photo-badge');
  const badgeTextEl = document.getElementById('tour-photo-badge-text');
  const extraHintEl = document.getElementById('tour-photo-extra-hint');
  const dotsEl = document.getElementById('tour-photo-dots');

  if (badgeEl) {
    if (tourPhotos.length > 1) {
      badgeEl.classList.remove('hidden');
      if (badgeTextEl) {
        badgeTextEl.textContent = `写真 ${safePhotoIdx + 1} / ${tourPhotos.length}`;
      }
      if (extraHintEl) {
        if (allPhotos.length >= 5) {
          extraHintEl.textContent = `全${allPhotos.length}枚`;
          extraHintEl.classList.remove('hidden');
        } else {
          extraHintEl.classList.add('hidden');
        }
      }
      if (dotsEl) {
        dotsEl.innerHTML = tourPhotos
          .map((_, idx) => `<span class="tour-photo-dot ${idx === safePhotoIdx ? 'active' : ''}"></span>`)
          .join('');
      }
    } else {
      badgeEl.classList.add('hidden');
    }
  }

  // 2. 写真クロスフェード & Ken Burns アニメーション
  const layer0 = document.getElementById('tour-photo-layer-0');
  const layer1 = document.getElementById('tour-photo-layer-1');
  const ambientImg = document.getElementById('tour-ambient-img');
  const photoUrl = tourPhotos[safePhotoIdx] || '';

  if (layer0 && layer1) {
    const layers = [layer0, layer1];
    if (!photoUrl) {
      layers.forEach(l => {
        l.classList.remove('active', 'kb-a', 'kb-b');
        l.removeAttribute('src');
      });
      if (ambientImg) {
        ambientImg.classList.remove('visible');
        ambientImg.removeAttribute('src');
      }
    } else {
      const nextLayerIndex = activePhotoLayer === 0 ? 1 : 0;
      const incoming = layers[nextLayerIndex];
      const outgoing = layers[activePhotoLayer];

      kbToggle = !kbToggle;
      const kbClass = kbToggle ? 'kb-a' : 'kb-b';

      incoming.classList.remove('active', 'kb-a', 'kb-b');
      if (incoming.getAttribute('src') !== photoUrl) {
        incoming.src = photoUrl;
      }
      // アニメーション再起動のためリフローを強制
      void incoming.offsetWidth;
      incoming.classList.add('active', kbClass);
      outgoing.classList.remove('active');

      activePhotoLayer = nextLayerIndex;

      if (ambientImg) {
        if (ambientImg.getAttribute('src') !== photoUrl) {
          ambientImg.src = photoUrl;
        }
        ambientImg.classList.add('visible');
      }
    }
  }

  // 3. 現在の写真ステップ経過時間をリセットしてプログレスバーに即反映
  elapsedMs = 0;
  lastFrameTs = null;
  updateProgressBars(0);
}

/* ==========================================================================
   アニメーションループ & 再生・ナビゲーション制御
   ========================================================================== */

function startRafLoop() {
  stopRafLoop();
  lastFrameTs = null;

  const tick = (now) => {
    if (phase !== 'playing') {
      rafId = null;
      return;
    }

    if (isPlaying && !isHoldPaused && !isLightboxOpen) {
      if (lastFrameTs !== null) {
        const delta = Math.min(now - lastFrameTs, 120);
        elapsedMs += delta * playbackSpeed;
      }
      lastFrameTs = now;

      const duration = getStepDurationMs(currentMemories[currentSpotIndex]);
      const fraction = Math.min(1, elapsedMs / duration);
      updateProgressBars(fraction);

      if (elapsedMs >= duration) {
        goNext(true);
      }
    } else {
      lastFrameTs = now;
    }

    if (phase === 'playing') {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  };

  rafId = requestAnimationFrame(tick);
}

function stopRafLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  lastFrameTs = null;
}

function updatePlayPauseUI() {
  const btn = document.getElementById('btn-tour-play-pause');
  if (btn) {
    btn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
  }
  if (stageEl) {
    stageEl.classList.toggle('is-paused', !isPlaying);
  }
}

function setHoldPaused(paused) {
  isHoldPaused = paused;
  if (stageEl) {
    stageEl.classList.toggle('is-hold-paused', paused);
  }
  if (!paused) {
    lastFrameTs = null;
  }
}

function togglePlayPause() {
  if (phase !== 'playing') return;
  isPlaying = !isPlaying;
  lastFrameTs = null;
  updatePlayPauseUI();
}

function cyclePlaybackSpeed() {
  speedIndex = (speedIndex + 1) % SPEED_STEPS.length;
  playbackSpeed = SPEED_STEPS[speedIndex];
  const btn = document.getElementById('btn-tour-speed');
  if (btn) {
    btn.textContent = `${playbackSpeed.toFixed(1)}x`;
  }
}

/**
 * 次へ進む（次の写真 -> スポット末尾なら次のスポット -> 最終なら終了カード）
 * @param {boolean} _fromTimer
 */
function goNext(_fromTimer = false) {
  if (phase !== 'playing') return;
  const mem = currentMemories[currentSpotIndex];
  const tourPhotos = getTourSpotPhotos(mem);

  if (currentPhotoIndex < tourPhotos.length - 1) {
    renderPhoto(currentSpotIndex, currentPhotoIndex + 1);
    return;
  }

  if (currentSpotIndex < currentMemories.length - 1) {
    currentSpotIndex++;
    currentPhotoIndex = 0;
    renderSpotMeta(currentSpotIndex);
    renderPhoto(currentSpotIndex, 0);
    return;
  }

  enterOutroPhase();
}

/**
 * 前へ戻る（前の写真 -> スポット先頭なら前のスポットの最後の写真へ）
 */
function goPrev() {
  if (phase !== 'playing') return;

  if (currentPhotoIndex > 0) {
    renderPhoto(currentSpotIndex, currentPhotoIndex - 1);
    return;
  }

  if (currentSpotIndex > 0) {
    currentSpotIndex--;
    const prevPhotos = getTourSpotPhotos(currentMemories[currentSpotIndex]);
    const lastPhotoIdx = Math.max(0, prevPhotos.length - 1);
    renderSpotMeta(currentSpotIndex);
    renderPhoto(currentSpotIndex, lastPhotoIdx);
    return;
  }

  // 先頭スポット・先頭写真の場合は冒頭から再生し直す
  renderPhoto(0, 0);
}

/* ==========================================================================
   開始カード（2秒） & 終了カード フェーズ管理
   ========================================================================== */

function enterIntroPhase() {
  phase = 'intro';
  isPlaying = false;
  stopRafLoop();

  const introCard = document.getElementById('tour-intro-card');
  const outroCard = document.getElementById('tour-outro-card');
  const introTitle = document.getElementById('tour-intro-title');
  const introMeta = document.getElementById('tour-intro-meta');
  const introBg = document.getElementById('tour-intro-bg');

  if (outroCard) outroCard.classList.add('hidden');
  if (introTitle) introTitle.textContent = albumDisplayName;

  const dateRange = formatDateRange(currentMemories);
  const spotLabel = `${currentMemories.length} スポット`;
  if (introMeta) {
    introMeta.textContent = dateRange ? `${dateRange} · ${spotLabel}` : spotLabel;
  }

  const coverUrl = resolveAlbumCover(currentMemories, albumDisplayName);
  if (introBg) {
    if (coverUrl) {
      introBg.src = coverUrl;
      introBg.style.display = 'block';
    } else {
      introBg.removeAttribute('src');
      introBg.style.display = 'none';
    }
  }

  const ambientImg = document.getElementById('tour-ambient-img');
  if (ambientImg) {
    if (coverUrl) {
      ambientImg.src = coverUrl;
      ambientImg.classList.add('visible');
    } else {
      ambientImg.classList.remove('visible');
    }
  }

  // 上段バー・下段バー・1件目のメタ情報も背景で整えておく
  buildSpotProgressSegments(currentMemories.length);
  renderSpotMeta(0);
  updateProgressBars(0);

  if (introCard) introCard.classList.remove('hidden');

  if (introTimer) {
    clearTimeout(introTimer);
    introTimer = null;
  }

  const sessionAtStart = tourSessionId;
  introTimer = setTimeout(() => {
    introTimer = null;
    if (sessionAtStart !== tourSessionId || phase !== 'intro') return;
    beginPlayingPhase();
  }, INTRO_DURATION_MS);
}

function beginPlayingPhase() {
  const introCard = document.getElementById('tour-intro-card');
  const outroCard = document.getElementById('tour-outro-card');
  if (introCard) introCard.classList.add('hidden');
  if (outroCard) outroCard.classList.add('hidden');

  phase = 'playing';
  currentSpotIndex = 0;
  currentPhotoIndex = 0;
  isPlaying = true;
  setHoldPaused(false);
  updatePlayPauseUI();

  renderSpotMeta(0);
  renderPhoto(0, 0);
  invalidateMiniMapSoon();
  startRafLoop();
}

function enterOutroPhase() {
  phase = 'outro';
  isPlaying = false;
  setHoldPaused(false);
  stopRafLoop();
  updateProgressBars(1);

  const outroCard = document.getElementById('tour-outro-card');
  const outroTitle = document.getElementById('tour-outro-title');
  const outroMeta = document.getElementById('tour-outro-meta');
  const outroBg = document.getElementById('tour-outro-bg');

  if (outroTitle) outroTitle.textContent = albumDisplayName;
  const dateRange = formatDateRange(currentMemories);
  const spotLabel = `全 ${currentMemories.length} スポットを振り返りました`;
  if (outroMeta) {
    outroMeta.textContent = dateRange ? `${dateRange} · ${spotLabel}` : spotLabel;
  }

  const coverUrl = resolveAlbumCover(currentMemories, albumDisplayName);
  if (outroBg) {
    if (coverUrl) {
      outroBg.src = coverUrl;
      outroBg.style.display = 'block';
    } else {
      outroBg.removeAttribute('src');
      outroBg.style.display = 'none';
    }
  }

  if (outroCard) outroCard.classList.remove('hidden');
}

function restartFromBeginning() {
  if (introTimer) {
    clearTimeout(introTimer);
    introTimer = null;
  }
  beginPlayingPhase();
}

/* ==========================================================================
   常時表示ミニ地図（ルート線 + 現在地ピン追従）
   ========================================================================== */

function invalidateMiniMapSoon() {
  if (!miniMap) return;
  const run = () => {
    try {
      if (miniMap) miniMap.invalidateSize({ animate: false });
    } catch (_) {}
  };
  requestAnimationFrame(run);
  setTimeout(run, 160);
  setTimeout(run, 420);
}

function destroyMiniMap() {
  if (miniMapRouteAbortController) {
    try {
      miniMapRouteAbortController.abort();
    } catch (_) {}
    miniMapRouteAbortController = null;
  }
  if (miniMapResizeObserver) {
    try {
      miniMapResizeObserver.disconnect();
    } catch (_) {}
    miniMapResizeObserver = null;
  }
  if (miniMap) {
    try {
      miniMap.remove();
    } catch (_) {}
    miniMap = null;
  }
  miniMapRouteGroup = null;
  miniMapCurrentMarker = null;
}

/**
 * ミニ地図を初期化し、アルバムルートとスポットピンを描画
 * @param {number} sessionId
 */
function initMiniMap(sessionId) {
  destroyMiniMap();

  const mapEl = document.getElementById('tour-minimap');
  if (!mapEl) return;

  miniMap = L.map(mapEl, {
    zoomControl: false,
    attributionControl: false,
    scrollWheelZoom: false,
    dragging: false,
    touchZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false
  });

  L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20
  }).addTo(miniMap);

  miniMapRouteGroup = L.featureGroup().addTo(miniMap);

  const validSpots = currentMemories.filter(
    m => typeof m.lat === 'number' && typeof m.lng === 'number' && !isNaN(m.lat) && !isNaN(m.lng)
  );
  const points = validSpots.map(m => [m.lat, m.lng]);

  if (points.length === 0) {
    miniMapTargetZoom = 5;
    miniMap.setView([36.2048, 138.2529], 5);
  } else if (points.length === 1) {
    miniMapTargetZoom = 13;
    miniMap.setView(points[0], 13);
  } else {
    const bounds = L.latLngBounds(points);
    miniMap.fitBounds(bounds, { padding: [22, 22] });
    const fitZ = miniMap.getZoom();
    // 移動の追従感が分かりつつ周辺道路も見える適切なズーム範囲に収める
    miniMapTargetZoom = Math.max(10, Math.min(14, (fitZ || 11) + 1));
  }

  // 全スポットの控えめなドットピン
  points.forEach((pt) => {
    L.circleMarker(pt, {
      radius: 3.5,
      color: '#ffffff',
      weight: 1.5,
      fillColor: '#60a5fa',
      fillOpacity: 0.9
    }).addTo(miniMapRouteGroup);
  });

  // アルバムルート線（まず即座に破線を描画し、非同期でOSRM道なりルートへ差し替え）
  const drawRouteLines = (coords, isRoadSnapped) => {
    if (!miniMap || !miniMapRouteGroup || sessionId !== tourSessionId) return;
    // 既存の線レイヤーのみ削除
    miniMapRouteGroup.eachLayer((layer) => {
      if (layer instanceof L.Polyline && !(layer instanceof L.CircleMarker)) {
        miniMapRouteGroup.removeLayer(layer);
      }
    });

    if (isRoadSnapped) {
      L.polyline(coords, {
        color: '#ffffff',
        weight: 5,
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(miniMapRouteGroup).bringToBack();
      L.polyline(coords, {
        color: '#2563eb',
        weight: 3,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(miniMapRouteGroup);
    } else {
      L.polyline(coords, {
        color: '#60a5fa',
        weight: 2.5,
        opacity: 0.85,
        dashArray: '5, 6',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(miniMapRouteGroup).bringToBack();
    }
  };

  if (points.length >= 2) {
    drawRouteLines(points, false);

    const controller = new AbortController();
    miniMapRouteAbortController = controller;
    const timeoutId = setTimeout(() => {
      try {
        controller.abort();
      } catch (_) {}
    }, 6000);

    (async () => {
      try {
        const CHUNK_SIZE = 15;
        const roadCoords = [];
        for (let i = 0; i < points.length - 1; i += (CHUNK_SIZE - 1)) {
          if (sessionId !== tourSessionId) return;
          const chunk = points.slice(i, i + CHUNK_SIZE);
          if (chunk.length < 2) break;

          try {
            const coordsString = chunk.map(p => `${p[1]},${p[0]}`).join(';');
            const url = `https://router.project-osrm.org/route/v1/driving/${coordsString}?overview=full&geometries=geojson`;
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) throw new Error(`OSRM ${res.status}`);
            const data = await res.json();
            if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
              throw new Error('OSRM empty');
            }
            const seg = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
            if (roadCoords.length > 0) roadCoords.push(...seg.slice(1));
            else roadCoords.push(...seg);
          } catch (_) {
            if (roadCoords.length > 0) roadCoords.push(...chunk.slice(1));
            else roadCoords.push(...chunk);
          }
        }
        clearTimeout(timeoutId);
        if (sessionId === tourSessionId && roadCoords.length >= 2) {
          drawRouteLines(roadCoords, true);
        }
      } catch (_) {
        clearTimeout(timeoutId);
      }
    })();
  }

  // 現在地パルスマーカーを作成
  const pulseIcon = L.divIcon({
    className: 'tour-minimap-pulse-icon',
    html: `
      <div class="tour-minimap-pulse-wrap">
        <div class="tour-minimap-pulse-ring"></div>
        <div class="tour-minimap-pulse-dot"></div>
      </div>
    `,
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  const initialPoint = points[0] || [36.2048, 138.2529];
  miniMapCurrentMarker = L.marker(initialPoint, {
    icon: pulseIcon,
    zIndexOffset: 1000
  }).addTo(miniMap);

  // リサイズやレイアウト切り替え時のタイル崩れ防止
  const cardEl = document.getElementById('tour-minimap-card');
  if (cardEl && typeof ResizeObserver !== 'undefined') {
    miniMapResizeObserver = new ResizeObserver(() => {
      if (miniMap) {
        try {
          miniMap.invalidateSize({ animate: false });
        } catch (_) {}
      }
    });
    miniMapResizeObserver.observe(cardEl);
  }

  invalidateMiniMapSoon();
}

/**
 * ミニ地図の現在地ピンおよび視点を指定スポットへ移動
 * @param {Object} mem
 */
function updateMiniMapToSpot(mem) {
  if (!miniMap || !mem) return;
  if (typeof mem.lat !== 'number' || typeof mem.lng !== 'number' || isNaN(mem.lat) || isNaN(mem.lng)) {
    return;
  }
  const latlng = [mem.lat, mem.lng];
  if (miniMapCurrentMarker) {
    miniMapCurrentMarker.setLatLng(latlng);
  }
  try {
    miniMap.flyTo(latlng, miniMapTargetZoom, {
      animate: true,
      duration: 0.65
    });
  } catch (_) {
    miniMap.setView(latlng, miniMapTargetZoom);
  }
}

/* ==========================================================================
   ツアー内ライトボックス（見出しにスポット名を繰り返さず「写真 n / N」のみ表示）
   ========================================================================== */

function renderTourLightbox() {
  const headingEl = document.getElementById('tour-lightbox-heading');
  const imgEl = document.getElementById('tour-lightbox-img');
  const prevBtn = document.getElementById('btn-tour-lightbox-prev');
  const nextBtn = document.getElementById('btn-tour-lightbox-next');
  const dotsEl = document.getElementById('tour-lightbox-dots');

  if (!lightboxPhotos.length) return;

  if (headingEl) {
    headingEl.textContent = `写真 ${lightboxIndex + 1} / ${lightboxPhotos.length}`;
  }
  if (imgEl) {
    imgEl.src = lightboxPhotos[lightboxIndex];
  }
  const hideNav = lightboxPhotos.length <= 1;
  if (prevBtn) prevBtn.classList.toggle('hidden', hideNav);
  if (nextBtn) nextBtn.classList.toggle('hidden', hideNav);

  if (dotsEl) {
    if (lightboxPhotos.length <= 1) {
      dotsEl.innerHTML = '';
    } else {
      dotsEl.innerHTML = lightboxPhotos
        .map((_, idx) => `<span class="tour-lightbox-dot ${idx === lightboxIndex ? 'active' : ''}" data-idx="${idx}"></span>`)
        .join('');
      dotsEl.querySelectorAll('.tour-lightbox-dot').forEach((dot) => {
        dot.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = parseInt(dot.dataset.idx, 10);
          if (!isNaN(idx)) {
            lightboxIndex = idx;
            renderTourLightbox();
          }
        });
      });
    }
  }
}

function openTourLightbox(startIdx = 0) {
  const mem = currentMemories[currentSpotIndex];
  const allPhotos = getAllSpotPhotos(mem);
  if (allPhotos.length === 0) return;

  wasPlayingBeforeLightbox = isPlaying;
  isLightboxOpen = true;
  if (stageEl) stageEl.classList.add('is-paused');

  lightboxPhotos = allPhotos;
  lightboxIndex = Math.max(0, Math.min(startIdx, allPhotos.length - 1));
  renderTourLightbox();

  const lbEl = document.getElementById('tour-lightbox');
  if (lbEl) lbEl.classList.remove('hidden');
}

function stepTourLightbox(delta) {
  if (!lightboxPhotos.length) return;
  lightboxIndex = (lightboxIndex + delta + lightboxPhotos.length) % lightboxPhotos.length;
  renderTourLightbox();
}

function closeTourLightbox() {
  const lbEl = document.getElementById('tour-lightbox');
  if (lbEl) lbEl.classList.add('hidden');
  isLightboxOpen = false;
  lightboxPhotos = [];
  lastFrameTs = null;

  if (stageEl) {
    stageEl.classList.toggle('is-paused', !wasPlayingBeforeLightbox);
  }
  isPlaying = wasPlayingBeforeLightbox;
  updatePlayPauseUI();
}

/* ==========================================================================
   公開 API（既存シグネチャを維持）
   ========================================================================== */

/**
 * ツアーを開始する
 * @param {Array<Object>} memories
 * @param {Object} [map]
 */
export function startAlbumTour(memories = [], map = null) {
  if (!memories || memories.length === 0) {
    alert('ツアー再生する思い出がありません。');
    return;
  }

  stopTour();
  createTourDOM();

  tourSessionId++;
  mapInstance = map;

  // 既存の時系列順（古い順）を維持
  currentMemories = [...memories].sort((a, b) => {
    const timeA = new Date(a.datetime || a.timestamp || 0).getTime();
    const timeB = new Date(b.datetime || b.timestamp || 0).getTime();
    return timeA - timeB;
  });

  albumDisplayName = resolveAlbumTitle(currentMemories);
  currentSpotIndex = 0;
  currentPhotoIndex = 0;
  speedIndex = 0;
  playbackSpeed = SPEED_STEPS[0];
  elapsedMs = 0;

  const speedBtn = document.getElementById('btn-tour-speed');
  if (speedBtn) speedBtn.textContent = '1.0x';

  // 写真レイヤーをリセット
  activePhotoLayer = 0;
  ['tour-photo-layer-0', 'tour-photo-layer-1'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.remove('active', 'kb-a', 'kb-b');
      el.removeAttribute('src');
    }
  });

  if (tourContainer) {
    tourContainer.classList.remove('hidden');
  }

  initMiniMap(tourSessionId);
  enterIntroPhase();
}

/**
 * ツアーを停止して閉じる
 */
export function stopTour() {
  tourSessionId++;
  phase = 'idle';
  isPlaying = false;
  setHoldPaused(false);
  stopRafLoop();

  if (introTimer) {
    clearTimeout(introTimer);
    introTimer = null;
  }
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }

  const lbEl = document.getElementById('tour-lightbox');
  if (lbEl) lbEl.classList.add('hidden');
  isLightboxOpen = false;
  lightboxPhotos = [];

  const introCard = document.getElementById('tour-intro-card');
  if (introCard) introCard.classList.add('hidden');
  const outroCard = document.getElementById('tour-outro-card');
  if (outroCard) outroCard.classList.add('hidden');

  destroyMiniMap();

  if (tourContainer) {
    tourContainer.classList.add('hidden');
  }
}
