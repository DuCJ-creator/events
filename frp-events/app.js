const CONFIG_URL = "data/events.json";
const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov"];
const DOCUMENT_EXTENSIONS = [".pdf"];
const TREE_CACHE_TTL = 60_000;
const TREE_REQUEST_TIMEOUT = 12_000;
const CAROUSEL_AUTOPLAY_DELAY = 5_000;
const CAROUSEL_IMAGE_WIDTH = 1280;
const DIALOG_IMAGE_WIDTH = 2200;

const root = document.querySelector("#events-root");
const dialog = document.querySelector("#media-dialog");
const dialogTitle = document.querySelector("#dialog-title");
const dialogContent = document.querySelector("#dialog-content");
const closeDialogButton = document.querySelector(".dialog-close");
let lastDialogTrigger = null;
const carouselTimers = new WeakMap();
const coverRequests = new Map();
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const extensionOf = (path) => path.slice(path.lastIndexOf(".")).toLowerCase();
const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
const readableName = (path) => decodeURIComponent(path.split("/").pop()).replace(/[-_]/g, " ");

function youtubeId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1);
    if (parsed.pathname.startsWith("/shorts/")) return parsed.pathname.split("/")[2];
    if (parsed.pathname.startsWith("/embed/")) return parsed.pathname.split("/")[2];
    return parsed.searchParams.get("v");
  } catch {
    return null;
  }
}

function isYoutubeShort(url) {
  try {
    return new URL(url).pathname.startsWith("/shorts/");
  } catch {
    return false;
  }
}

function rawUrl(github, path) {
  return `https://raw.githubusercontent.com/${github.owner}/${github.repo}/${github.branch}/${encodePath(path)}`;
}

function optimizedImageUrl(url, width, quality) {
  const optimized = new URL("https://wsrv.nl/");
  optimized.searchParams.set("url", url);
  optimized.searchParams.set("w", String(width));
  optimized.searchParams.set("q", String(quality));
  optimized.searchParams.set("output", "webp");
  optimized.searchParams.set("default", "1");
  return optimized.toString();
}

function repositoryKey(github) {
  return `${github.owner}/${github.repo}@${github.branch}`;
}

function githubFolderFromUrl(value) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.hostname !== "github.com" || parts[2] !== "tree" || parts.length < 5) return null;
    return {
      owner: parts[0],
      repo: parts[1],
      branch: parts[3],
      path: decodeURIComponent(parts.slice(4).join("/"))
    };
  } catch {
    return null;
  }
}

function normalizeMediaSource(folder, defaultGithub, mediaLibraries = {}) {
  const libraryId = typeof folder === "string" && folder.startsWith("@") ? folder.slice(1) : null;
  const configuredSource = libraryId
    ? mediaLibraries[libraryId]
    : folder;
  if (!configuredSource) return null;
  if (typeof configuredSource === "string") {
    const source = githubFolderFromUrl(configuredSource) ?? { ...defaultGithub, path: configuredSource };
    return { ...source, label: libraryId ?? readableName(source.path) };
  }
  if (configuredSource.url) {
    const source = githubFolderFromUrl(configuredSource.url);
    return source ? { ...source, label: configuredSource.label ?? libraryId ?? readableName(source.path) } : null;
  }
  return {
    owner: configuredSource.owner ?? defaultGithub.owner,
    repo: configuredSource.repo ?? defaultGithub.repo,
    branch: configuredSource.branch ?? defaultGithub.branch,
    path: configuredSource.path,
    label: configuredSource.label ?? libraryId ?? readableName(configuredSource.path ?? "media")
  };
}

async function loadRepositoryTree(github) {
  const cacheKey = `frp-events-tree:${github.owner}/${github.repo}@${github.branch}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey));
    if (cached && Date.now() - cached.savedAt < TREE_CACHE_TTL && Array.isArray(cached.files)) {
      return cached.files;
    }
  } catch {
    // Storage can be unavailable in private browsing; the network path still works.
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), TREE_REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetch(`https://api.github.com/repos/${github.owner}/${github.repo}/git/trees/${github.branch}?recursive=1`, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: controller.signal
    });
  } finally {
    window.clearTimeout(timeout);
  }
  if (!response.ok) throw new Error(`GitHub API ${response.status}`);
  const data = await response.json();
  const files = data.tree
    .filter((item) => item.type === "blob")
    .map((item) => ({ path: item.path, size: item.size ?? 0 }));
  try {
    localStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), files }));
  } catch {
    // A cache write failure should never block the gallery.
  }
  return files;
}

function mediaForEvent(event, github, repositoryTrees, mediaLibraries) {
  const seenUrls = new Set();
  const repositoryMedia = event.mediaFolders.flatMap((folder) => {
    const source = normalizeMediaSource(folder, github, mediaLibraries);
    if (!source?.path) return [];
    const tree = repositoryTrees.get(repositoryKey(source)) ?? [];
    return tree
      .filter((file) => file.size > 100)
      .filter((file) => file.path.startsWith(`${source.path}/`))
      .filter((file) => [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...DOCUMENT_EXTENSIONS].includes(extensionOf(file.path)))
      .map((file) => {
        const type = IMAGE_EXTENSIONS.includes(extensionOf(file.path)) ? "image" : VIDEO_EXTENSIONS.includes(extensionOf(file.path)) ? "video" : "document";
        const url = rawUrl(source, file.path);
        return {
          type,
          title: readableName(file.path),
          url,
          previewUrl: type === "image" ? optimizedImageUrl(url, CAROUSEL_IMAGE_WIDTH, 76) : null,
          dialogUrl: type === "image" ? optimizedImageUrl(url, DIALOG_IMAGE_WIDTH, 84) : null,
          sourcePath: file.path,
          groupId: `${repositoryKey(source)}:${source.path}`,
          groupLabel: source.label
        };
      });
  }).filter((item) => {
    if (seenUrls.has(item.url)) return false;
    seenUrls.add(item.url);
    return true;
  });

  const youtubeMedia = event.youtubeUrls.map((url) => {
    const id = youtubeId(url);
    return id ? {
      type: "youtube",
      isPortrait: isYoutubeShort(url),
      title: "YouTube 活動影片",
      url,
      id,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      groupId: `${event.id}:youtube`,
      groupLabel: "活動影片"
    } : null;
  }).filter(Boolean);

  return [...youtubeMedia, ...repositoryMedia];
}

function mediaPanelMarkup(event, media, state = "ready") {
  if (state === "loading") {
    return `
      <div class="media-loading" role="status">
        <span class="media-loading-dot" aria-hidden="true"></span>
        <span>正在準備活動照片…</span>
      </div>`;
  }

  if (state === "error") {
    return `
      <div class="media-placeholder"><p><strong>相簿目前無法同步</strong><br />活動內容仍可正常瀏覽，稍後重新整理即可再次載入照片。</p></div>`;
  }

  const mediaMarkup = media.length
    ? carouselMarkup(event, media)
    : `<div class="media-placeholder"><p><strong>影像即將登場</strong></p></div>`;

  return `
    ${mediaMarkup}`;
}

function eventMarkup(event, media, mediaState = "ready") {
  const links = event.links.map((link) => `
    <a class="event-action${link.secondary ? " secondary" : ""}" href="${link.url}" target="_blank" rel="noopener noreferrer">
      ${link.label}<span aria-hidden="true">↗</span>
    </a>`).join("");

  return `
    <article class="event-section" id="${event.id}">
      <div class="event-copy">
        <span class="event-index">${event.index}</span>
        <h2>${event.titleZh}<span lang="en">${event.titleEn}</span></h2>
        <p>${event.description}</p>
        <div class="event-links">${links}</div>
      </div>
      <div class="media-panel" data-media-panel="${event.id}" aria-busy="${mediaState === "loading"}">
        ${mediaPanelMarkup(event, media, mediaState)}
      </div>
    </article>`;
}

function mediaCover(item) {
  return item.type === "image" ? item.previewUrl : item.type === "youtube" ? item.thumbnail : null;
}

function mediaVisualMarkup(item, ready = false, loadedCover = null) {
  const cover = loadedCover ?? mediaCover(item);
  if (cover) {
    const orientationClass = item.type === "image"
      ? item.orientationKnown ? item.isPortraitImage ? " is-portrait-photo" : "" : " is-orientation-pending"
      : item.isPortrait ? " is-portrait" : "";
    return `<img class="carousel-image${orientationClass}" src="${cover}" alt="" loading="${ready ? "eager" : "lazy"}" decoding="async" fetchpriority="${ready ? "high" : "low"}" />`;
  }
  const label = item.type === "document" ? "PDF DOCUMENT" : "VIDEO RECORDING";
  return `<span class="carousel-file-card"><span>${label}</span><strong>${item.title}</strong></span>`;
}

function unavailableVisualMarkup() {
  return `<span class="carousel-file-card carousel-load-error"><span>IMAGE UNAVAILABLE</span><strong>照片暫時無法載入</strong></span>`;
}

function requestCover(cover) {
  if (coverRequests.has(cover)) return coverRequests.get(cover);
  const request = new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (loaded) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      resolve({ loaded, width: image.naturalWidth, height: image.naturalHeight });
    };
    const timeout = window.setTimeout(() => finish(false), TREE_REQUEST_TIMEOUT);
    image.decoding = "async";
    image.onload = async () => {
      try { await image.decode(); } catch { /* The decoded image can still be displayed. */ }
      finish(true);
    };
    image.onerror = () => finish(false);
    image.src = cover;
  });
  coverRequests.set(cover, request);
  request.then((result) => { if (!result.loaded) coverRequests.delete(cover); });
  return request;
}

async function loadCover(item) {
  const cover = mediaCover(item);
  if (!cover) return { url: null, isPortraitImage: false };
  const primary = await requestCover(cover);
  if (primary.loaded) {
    return { url: cover, isPortraitImage: item.type === "image" && primary.height > primary.width };
  }
  if (item.type === "image" && item.url !== cover) {
    const fallback = await requestCover(item.url);
    if (fallback.loaded) return { url: item.url, isPortraitImage: fallback.height > fallback.width };
  }
  return null;
}

function carouselDisplayTitle(item, index) {
  if (item.type === "image") return `Event Photo ${String(index + 1).padStart(2, "0")}`;
  if (item.type === "youtube") return `YouTube Video ${String(index + 1).padStart(2, "0")}`;
  if (item.type === "video") return `Event Video ${String(index + 1).padStart(2, "0")}`;
  return item.title;
}

function mediaGroups(media) {
  const groups = new Map();
  media.forEach((item) => {
    if (!groups.has(item.groupId)) groups.set(item.groupId, { id: item.groupId, label: item.groupLabel, count: 0 });
    groups.get(item.groupId).count += 1;
  });
  return [...groups.values()];
}

function carouselMarkup(event, media) {
  const groups = mediaGroups(media);
  const activeGroup = groups[0];
  const activeMedia = media.filter((item) => item.groupId === activeGroup.id);
  const item = activeMedia[0];
  const itemIndex = media.indexOf(item);
  const disabled = activeMedia.length < 2 ? " disabled" : "";
  const groupOptions = groups.length > 1 ? `
      <div class="carousel-groups" role="group" aria-label="${event.titleZh}活動選項">
        <span class="carousel-groups-label">Choose event / 選擇活動</span>
        <div class="carousel-group-options">
          ${groups.map((group, index) => `<label class="carousel-group" data-carousel-group="${group.id}"><input class="carousel-group-input" type="radio" name="${event.id}-media-group"${index === 0 ? " checked" : ""} /><span>${group.label}</span><small>${String(group.count).padStart(2, "0")}</small></label>`).join("")}
        </div>
      </div>` : "";
  return `
    <div class="media-carousel" data-event="${event.id}" data-group="${activeGroup.id}" data-index="0" aria-roledescription="carousel" aria-label="${event.titleZh}圖片集">
      <button class="carousel-stage${item.isPortrait ? " is-portrait" : ""}" type="button" data-carousel-open data-media-index="${itemIndex}" aria-label="放大查看 ${item.title}">
        <span class="carousel-visual">${mediaVisualMarkup(item)}</span>
        <span class="carousel-caption"><strong>${carouselDisplayTitle(item, 0)}</strong><span>View <span aria-hidden="true">↗</span></span></span>
      </button>
      <div class="carousel-footer">
        <div class="carousel-controls">
          <button class="carousel-control" type="button" data-carousel-direction="-1" aria-label="上一張"${disabled}><span aria-hidden="true">←</span></button>
          <span class="carousel-count"><strong>01</strong> / <span>${String(activeMedia.length).padStart(2, "0")}</span></span>
          <button class="carousel-control" type="button" data-carousel-direction="1" aria-label="下一張"${disabled}><span aria-hidden="true">→</span></button>
          <button class="carousel-autoplay" type="button" data-carousel-autoplay aria-label="暫停自動播放" aria-pressed="false"${disabled}><span aria-hidden="true">Ⅱ</span></button>
        </div>
        <div class="carousel-progress" aria-hidden="true"><span style="width:${100 / media.length}%"></span></div>
      </div>
      ${groupOptions}
    </div>`;
}

function activeCarouselMedia(carousel, media) {
  return media.filter((item) => item.groupId === carousel.dataset.group);
}

function clearCarouselTimer(carousel) {
  window.clearTimeout(carouselTimers.get(carousel));
  carouselTimers.delete(carousel);
}

function carouselCanAutoplay(carousel, media) {
  return activeCarouselMedia(carousel, media).length > 1
    && carousel.dataset.userPaused !== "true"
    && carousel.dataset.interacting !== "true"
    && carousel.dataset.visible !== "false"
    && !document.hidden
    && !dialog.open;
}

function updateAutoplayControl(carousel, media) {
  const control = carousel.querySelector("[data-carousel-autoplay]");
  if (!control) return;
  const unavailable = activeCarouselMedia(carousel, media).length < 2;
  const paused = unavailable || carousel.dataset.userPaused === "true";
  control.disabled = unavailable;
  control.setAttribute("aria-pressed", String(paused));
  control.setAttribute("aria-label", paused ? "播放輪播" : "暫停自動播放");
  control.querySelector("span").textContent = paused ? "▶" : "Ⅱ";
}

function scheduleCarousel(carousel, media) {
  clearCarouselTimer(carousel);
  updateAutoplayControl(carousel, media);
  if (!carouselCanAutoplay(carousel, media)) return;
  carouselTimers.set(carousel, window.setTimeout(async () => {
    await renderCarouselSlide(carousel, media, Number(carousel.dataset.index) + 1);
    scheduleCarousel(carousel, media);
  }, CAROUSEL_AUTOPLAY_DELAY));
}

function initializeCarouselAutoplay(carousel, media) {
  carousel.dataset.userPaused = String(reducedMotion.matches);
  carousel.dataset.interacting = "false";
  carousel.dataset.visible = "false";
  preloadFollowingSlide(carousel, media);
  scheduleCarousel(carousel, media);
}

function preloadFollowingSlide(carousel, media) {
  const activeMedia = activeCarouselMedia(carousel, media);
  if (activeMedia.length < 2) return;
  const nextIndex = (Number(carousel.dataset.index) + 1) % activeMedia.length;
  loadCover(activeMedia[nextIndex]);
}

async function renderCarouselSlide(carousel, media, requestedIndex) {
  const activeMedia = activeCarouselMedia(carousel, media);
  const index = (requestedIndex + activeMedia.length) % activeMedia.length;
  const item = activeMedia[index];
  const requestId = String(Number(carousel.dataset.loadRequest ?? 0) + 1);
  carousel.dataset.loadRequest = requestId;
  const visual = carousel.querySelector(".carousel-visual");
  visual.classList.add("is-loading");
  carousel.setAttribute("aria-busy", "true");
  const loadedCover = await loadCover(item);
  if (carousel.dataset.loadRequest !== requestId) return false;

  if (item.type === "image" && loadedCover) {
    item.orientationKnown = true;
    item.isPortraitImage = loadedCover.isPortraitImage;
  }

  carousel.dataset.index = String(index);
  const stage = carousel.querySelector(".carousel-stage");
  stage.classList.toggle("is-portrait", Boolean(item.isPortrait));
  stage.classList.toggle("is-portrait-photo", Boolean(item.isPortraitImage));
  stage.dataset.mediaIndex = String(media.indexOf(item));
  stage.setAttribute("aria-label", `放大查看 ${item.title}`);
  visual.innerHTML = loadedCover ? mediaVisualMarkup(item, true, loadedCover.url) : unavailableVisualMarkup();
  visual.classList.remove("is-loading");
  carousel.setAttribute("aria-busy", "false");
  carousel.querySelector(".carousel-caption strong").textContent = carouselDisplayTitle(item, index);
  carousel.querySelector(".carousel-count strong").textContent = String(index + 1).padStart(2, "0");
  carousel.querySelector(".carousel-count > span").textContent = String(activeMedia.length).padStart(2, "0");
  carousel.querySelector(".carousel-progress span").style.width = `${((index + 1) / activeMedia.length) * 100}%`;
  carousel.querySelectorAll("[data-carousel-direction]").forEach((control) => { control.disabled = activeMedia.length < 2; });
  updateAutoplayControl(carousel, media);
  preloadFollowingSlide(carousel, media);
  return Boolean(loadedCover);
}

function openMedia(item, eventTitle, trigger) {
  lastDialogTrigger = trigger;
  dialog.classList.toggle("is-portrait", Boolean(item.isPortrait));
  dialog.classList.toggle("is-portrait-image", Boolean(item.isPortraitImage));
  dialogTitle.textContent = `${eventTitle}｜${item.title}`;
  if (item.type === "image") {
    dialogContent.innerHTML = `<img src="${item.dialogUrl ?? item.url}" alt="${item.title}" decoding="async" />`;
  } else if (item.type === "youtube") {
    dialogContent.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${item.id}?playsinline=1&rel=0" title="${item.title}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
  } else if (item.type === "video") {
    dialogContent.innerHTML = `<video src="${item.url}" controls preload="metadata"><a href="${item.url}">下載影片</a></video>`;
  } else {
    dialogContent.innerHTML = `<div class="file-preview"><div><p>PDF 活動文件</p><a class="event-action" href="${item.url}" target="_blank" rel="noopener noreferrer">開啟或下載文件 <span aria-hidden="true">↗</span></a></div></div>`;
  }
  dialog.showModal();
  closeDialogButton.focus();
}

async function initialize() {
  try {
    const configResponse = await fetch(CONFIG_URL, { cache: "no-store" });
    if (!configResponse.ok) throw new Error("Unable to load event configuration");
    const config = await configResponse.json();
    const mediaMap = new Map();
    const visibilityObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const carousel = entry.target;
        const media = mediaMap.get(carousel.dataset.event);
        carousel.dataset.visible = String(entry.isIntersecting);
        if (!entry.isIntersecting) {
          clearCarouselTimer(carousel);
          return;
        }
        const activateCarousel = async () => {
          if (carousel.dataset.hydrated !== "true") {
            clearCarouselTimer(carousel);
            await renderCarouselSlide(carousel, media, Number(carousel.dataset.index));
            carousel.dataset.hydrated = "true";
          }
          if (carousel.dataset.visible === "true") scheduleCarousel(carousel, media);
        };
        activateCarousel();
      });
    }, { threshold: 0.15 });
    config.events.forEach((event) => mediaMap.set(event.id, []));
    const eventGroupIds = ["xmas", "recitation", "speech"];
    const grouped = config.events.filter((event) => eventGroupIds.includes(event.id));
    const rest = config.events.filter((event) => !eventGroupIds.includes(event.id));
    root.innerHTML = `<section class="events-category" id="events-category">
        <div class="category-head">
          <span class="category-index">CATEGORY / 01</span>
          <h2>活動 <span lang="en">Events</span></h2>
          <nav class="category-nav" aria-label="Events 活動">
            ${grouped.map((event, i) => `<button type="button" class="category-tab${i === 0 ? " is-active" : ""}" data-event-tab="${event.id}">${event.titleZh}</button>`).join("")}
          </nav>
        </div>
        ${grouped.map((event, i) => `<div class="category-panel" data-event-panel="${event.id}"${i === 0 ? "" : " hidden"}>${eventMarkup(event, [], "loading")}</div>`).join("")}
      </section>` + rest.map((event) => eventMarkup(event, [], "loading")).join("");
    root.setAttribute("aria-busy", "false");

    root.addEventListener("click", async (event) => {
      const groupControl = event.target.closest("[data-carousel-group]");
      if (groupControl) {
        const carousel = groupControl.closest(".media-carousel");
        carousel.dataset.group = groupControl.dataset.carouselGroup;
        groupControl.querySelector("input").checked = true;
        const media = mediaMap.get(carousel.dataset.event);
        clearCarouselTimer(carousel);
        await renderCarouselSlide(carousel, media, 0);
        scheduleCarousel(carousel, media);
        return;
      }

      const control = event.target.closest("[data-carousel-direction]");
      if (control) {
        const carousel = control.closest(".media-carousel");
        const media = mediaMap.get(carousel.dataset.event);
        clearCarouselTimer(carousel);
        await renderCarouselSlide(carousel, media, Number(carousel.dataset.index) + Number(control.dataset.carouselDirection));
        scheduleCarousel(carousel, media);
        return;
      }

      const autoplayControl = event.target.closest("[data-carousel-autoplay]");
      if (autoplayControl) {
        const carousel = autoplayControl.closest(".media-carousel");
        const media = mediaMap.get(carousel.dataset.event);
        carousel.dataset.userPaused = String(carousel.dataset.userPaused !== "true");
        scheduleCarousel(carousel, media);
        return;
      }

      const stage = event.target.closest("[data-carousel-open]");
      if (!stage) return;
      const carousel = stage.closest(".media-carousel");
      const eventConfig = config.events.find((item) => item.id === carousel.dataset.event);
      const item = mediaMap.get(carousel.dataset.event)[Number(stage.dataset.mediaIndex)];
      openMedia(item, eventConfig.titleZh, stage);
    });

    root.addEventListener("keydown", async (event) => {
      const groupInput = event.target.closest(".carousel-group-input");
      if (groupInput && [" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        const options = [...groupInput.closest(".carousel-group-options").querySelectorAll(".carousel-group-input")];
        const currentIndex = options.indexOf(groupInput);
        const direction = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1;
        const nextInput = [" ", "Enter"].includes(event.key)
          ? groupInput
          : options[(currentIndex + direction + options.length) % options.length];
        nextInput.focus();
        nextInput.click();
        return;
      }

      const stage = event.target.closest("[data-carousel-open]");
      if (!stage || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const carousel = stage.closest(".media-carousel");
      const media = mediaMap.get(carousel.dataset.event);
      clearCarouselTimer(carousel);
      await renderCarouselSlide(carousel, media, Number(carousel.dataset.index) + (event.key === "ArrowRight" ? 1 : -1));
      scheduleCarousel(carousel, media);
    });

    root.addEventListener("pointerover", (event) => {
      const carousel = event.target.closest(".media-carousel");
      if (!carousel || carousel.contains(event.relatedTarget)) return;
      carousel.dataset.interacting = "true";
      clearCarouselTimer(carousel);
    });

    root.addEventListener("pointerout", (event) => {
      const carousel = event.target.closest(".media-carousel");
      if (!carousel || carousel.contains(event.relatedTarget)) return;
      carousel.dataset.interacting = "false";
      scheduleCarousel(carousel, mediaMap.get(carousel.dataset.event));
    });

    root.addEventListener("focusin", (event) => {
      const carousel = event.target.closest(".media-carousel");
      if (!carousel) return;
      carousel.dataset.interacting = "true";
      clearCarouselTimer(carousel);
    });

    root.addEventListener("focusout", (event) => {
      const carousel = event.target.closest(".media-carousel");
      if (!carousel || carousel.contains(event.relatedTarget)) return;
      carousel.dataset.interacting = "false";
      scheduleCarousel(carousel, mediaMap.get(carousel.dataset.event));
    });

    document.addEventListener("visibilitychange", () => {
      document.querySelectorAll(".media-carousel").forEach((carousel) => {
        const media = mediaMap.get(carousel.dataset.event);
        if (document.hidden) clearCarouselTimer(carousel);
        else scheduleCarousel(carousel, media);
      });
    });

    reducedMotion.addEventListener("change", () => {
      document.querySelectorAll(".media-carousel").forEach((carousel) => {
        if (reducedMotion.matches) carousel.dataset.userPaused = "true";
        scheduleCarousel(carousel, mediaMap.get(carousel.dataset.event));
      });
    });

    const repositories = new Map();
    repositories.set(repositoryKey(config.github), config.github);
    config.events.forEach((event) => {
      event.mediaFolders.forEach((folder) => {
        const source = normalizeMediaSource(folder, config.github, config.mediaLibraries);
        if (!source?.path) return;
        repositories.set(repositoryKey(source), source);
      });
    });

    const repositoryTrees = new Map();
    const unavailableRepositories = new Set();
    await Promise.all([...repositories.entries()].map(async ([key, repository]) => {
      try {
        repositoryTrees.set(key, await loadRepositoryTree(repository));
      } catch {
        unavailableRepositories.add(key);
      }
    }));

    config.events.forEach((event) => {
      const eventRepositoryKeys = event.mediaFolders
        .map((folder) => normalizeMediaSource(folder, config.github, config.mediaLibraries))
        .filter((source) => source?.path)
        .map(repositoryKey);
      const media = mediaForEvent(event, config.github, repositoryTrees, config.mediaLibraries);
      const sourceUnavailable = eventRepositoryKeys.some((key) => unavailableRepositories.has(key));
      mediaMap.set(event.id, media);
      const panel = root.querySelector(`[data-media-panel="${event.id}"]`);
      panel.innerHTML = mediaPanelMarkup(event, media, sourceUnavailable && media.length === 0 ? "error" : "ready");
      panel.setAttribute("aria-busy", "false");
      const carousel = panel.querySelector(".media-carousel");
      if (carousel) {
        initializeCarouselAutoplay(carousel, media);
        visibilityObserver.observe(carousel);
      }
    });
    root.removeAttribute("aria-live");
  } catch (error) {
    root.setAttribute("aria-busy", "false");
    root.innerHTML = `<div class="error-state" role="alert"><div><strong>活動節目單暫時無法載入。</strong><br />請確認網站檔案已完整上傳，再重新整理頁面。</div></div>`;
    console.error(error);
  }
}

closeDialogButton.addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});
dialog.addEventListener("close", () => {
  dialogContent.replaceChildren();
  lastDialogTrigger?.focus();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && dialog.open) {
    event.preventDefault();
    dialog.close();
  }
});

const heroVideo = document.querySelector("[data-hero-video]");
heroVideo?.addEventListener("click", (event) => {
  event.preventDefault();
  const videoId = heroVideo.dataset.videoId;
  const shell = heroVideo.closest(".hero-video-shell");
  shell.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0" title="忠信 FRP 雙語活動影片" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
});

initialize();


// Events 類別分頁：預設第一個，點選才顯示
document.addEventListener("click", (event) => {
  const tab = event.target.closest("[data-event-tab]");
  if (tab) {
    document.querySelectorAll("[data-event-tab]").forEach((t) => t.classList.toggle("is-active", t === tab));
    document.querySelectorAll("[data-event-panel]").forEach((p) => { p.hidden = p.dataset.eventPanel !== tab.dataset.eventTab; });
    return;
  }
  const item = event.target.closest("[data-studio-video]");
  if (item) {
    document.querySelectorAll("[data-studio-video]").forEach((t) => t.classList.toggle("is-active", t === item));
    const shell = document.querySelector(".hero-video-shell");
    const id = item.dataset.studioVideo;
    shell.innerHTML = `<a class="hero-video" href="https://youtu.be/${id}" data-hero-video data-video-id="${id}" aria-label="播放 ${item.dataset.studioTitle}">
      <img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="${item.dataset.studioTitle} 影片封面" loading="eager" decoding="async" />
      <span class="hero-video-overlay"><span class="hero-video-play" aria-hidden="true">▶</span>
      <span><small>FEATURED FILM</small><strong>${item.dataset.studioTitle}</strong></span></span></a>`;
    shell.querySelector("[data-hero-video]").addEventListener("click", (e) => {
      e.preventDefault();
      shell.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0" title="${item.dataset.studioTitle}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
    });
  }
});
