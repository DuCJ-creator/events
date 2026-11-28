const CONFIG_URL = "data/events.json";
const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov"];
const DOCUMENT_EXTENSIONS = [".pdf"];
const TREE_CACHE_TTL = 60_000;
const TREE_REQUEST_TIMEOUT = 12_000;

const root = document.querySelector("#events-root");
const dialog = document.querySelector("#media-dialog");
const dialogTitle = document.querySelector("#dialog-title");
const dialogContent = document.querySelector("#dialog-content");
const closeDialogButton = document.querySelector(".dialog-close");
let lastDialogTrigger = null;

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

function rawUrl(github, path) {
  return `https://raw.githubusercontent.com/${github.owner}/${github.repo}/${github.branch}/${encodePath(path)}`;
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
  const configuredSource = typeof folder === "string" && folder.startsWith("@")
    ? mediaLibraries[folder.slice(1)]
    : folder;
  if (!configuredSource) return null;
  if (typeof configuredSource === "string") {
    return githubFolderFromUrl(configuredSource) ?? { ...defaultGithub, path: configuredSource };
  }
  return {
    owner: configuredSource.owner ?? defaultGithub.owner,
    repo: configuredSource.repo ?? defaultGithub.repo,
    branch: configuredSource.branch ?? defaultGithub.branch,
    path: configuredSource.path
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
      .map((file) => ({
        type: IMAGE_EXTENSIONS.includes(extensionOf(file.path)) ? "image" : VIDEO_EXTENSIONS.includes(extensionOf(file.path)) ? "video" : "document",
        title: readableName(file.path),
        url: rawUrl(source, file.path),
        sourcePath: file.path
      }));
  }).filter((item) => {
    if (seenUrls.has(item.url)) return false;
    seenUrls.add(item.url);
    return true;
  });

  const youtubeMedia = event.youtubeUrls.map((url) => {
    const id = youtubeId(url);
    return id ? { type: "youtube", title: "YouTube 活動影片", url, id, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } : null;
  }).filter(Boolean);

  return [...youtubeMedia, ...repositoryMedia];
}

function mediaPanelMarkup(event, media, state = "ready") {
  if (state === "loading") {
    return `
      <div class="media-status"><span>Gallery / Resources</span><span>Loading media</span></div>
      <div class="media-loading" role="status">
        <span class="media-loading-dot" aria-hidden="true"></span>
        <span>正在準備活動照片…</span>
      </div>`;
  }

  if (state === "error") {
    return `
      <div class="media-status"><span>Gallery / Resources</span><span>Temporarily unavailable</span></div>
      <div class="media-placeholder"><p><strong>相簿目前無法同步</strong><br />活動內容仍可正常瀏覽，稍後重新整理即可再次載入照片。</p></div>`;
  }

  const mediaMarkup = media.length
    ? carouselMarkup(event, media)
    : `<div class="media-placeholder"><p><strong>影像即將登場</strong><br />將圖片、PDF 或影片放進這項活動的 GitHub 素材資料夾，這裡便會自動顯示。</p></div>`;

  return `
    <div class="media-status"><span>Gallery / Resources</span><span>${media.length ? `${media.length} items` : "Awaiting media"}</span></div>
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

function mediaVisualMarkup(item) {
  const cover = item.type === "image" ? item.url : item.type === "youtube" ? item.thumbnail : null;
  if (cover) return `<img class="carousel-image" src="${cover}" alt="" loading="lazy" decoding="async" fetchpriority="low" />`;
  const label = item.type === "document" ? "PDF DOCUMENT" : "VIDEO RECORDING";
  return `<span class="carousel-file-card"><span>${label}</span><strong>${item.title}</strong></span>`;
}

function carouselDisplayTitle(item, index) {
  if (item.type === "image") return `Event Photo ${String(index + 1).padStart(2, "0")}`;
  if (item.type === "youtube") return `YouTube Video ${String(index + 1).padStart(2, "0")}`;
  if (item.type === "video") return `Event Video ${String(index + 1).padStart(2, "0")}`;
  return item.title;
}

function carouselMarkup(event, media) {
  const item = media[0];
  const disabled = media.length < 2 ? " disabled" : "";
  return `
    <div class="media-carousel" data-event="${event.id}" data-index="0" aria-roledescription="carousel" aria-label="${event.titleZh}圖片集">
      <button class="carousel-stage" type="button" data-carousel-open data-media-index="0" aria-label="放大查看 ${item.title}">
        <span class="carousel-visual">${mediaVisualMarkup(item)}</span>
        <span class="carousel-caption"><strong>${carouselDisplayTitle(item, 0)}</strong><span>View <span aria-hidden="true">↗</span></span></span>
      </button>
      <div class="carousel-footer">
        <div class="carousel-controls">
          <button class="carousel-control" type="button" data-carousel-direction="-1" aria-label="上一張"${disabled}><span aria-hidden="true">←</span></button>
          <span class="carousel-count" aria-live="polite"><strong>01</strong> / ${String(media.length).padStart(2, "0")}</span>
          <button class="carousel-control" type="button" data-carousel-direction="1" aria-label="下一張"${disabled}><span aria-hidden="true">→</span></button>
        </div>
        <div class="carousel-progress" aria-hidden="true"><span style="width:${100 / media.length}%"></span></div>
      </div>
    </div>`;
}

function renderCarouselSlide(carousel, media, requestedIndex) {
  const index = (requestedIndex + media.length) % media.length;
  const item = media[index];
  carousel.dataset.index = String(index);
  const stage = carousel.querySelector(".carousel-stage");
  stage.dataset.mediaIndex = String(index);
  stage.setAttribute("aria-label", `放大查看 ${item.title}`);
  carousel.querySelector(".carousel-visual").innerHTML = mediaVisualMarkup(item);
  carousel.querySelector(".carousel-caption strong").textContent = carouselDisplayTitle(item, index);
  carousel.querySelector(".carousel-count strong").textContent = String(index + 1).padStart(2, "0");
  carousel.querySelector(".carousel-progress span").style.width = `${((index + 1) / media.length) * 100}%`;
}

function openMedia(item, eventTitle, trigger) {
  lastDialogTrigger = trigger;
  dialogTitle.textContent = `${eventTitle}｜${item.title}`;
  if (item.type === "image") {
    dialogContent.innerHTML = `<img src="${item.url}" alt="${item.title}" />`;
  } else if (item.type === "youtube") {
    dialogContent.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${item.id}" title="${item.title}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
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
    config.events.forEach((event) => mediaMap.set(event.id, []));
    root.innerHTML = config.events.map((event) => eventMarkup(event, [], "loading")).join("");
    root.setAttribute("aria-busy", "false");

    root.addEventListener("click", (event) => {
      const control = event.target.closest("[data-carousel-direction]");
      if (control) {
        const carousel = control.closest(".media-carousel");
        const media = mediaMap.get(carousel.dataset.event);
        renderCarouselSlide(carousel, media, Number(carousel.dataset.index) + Number(control.dataset.carouselDirection));
        return;
      }

      const stage = event.target.closest("[data-carousel-open]");
      if (!stage) return;
      const carousel = stage.closest(".media-carousel");
      const eventConfig = config.events.find((item) => item.id === carousel.dataset.event);
      const item = mediaMap.get(carousel.dataset.event)[Number(stage.dataset.mediaIndex)];
      openMedia(item, eventConfig.titleZh, stage);
    });

    root.addEventListener("keydown", (event) => {
      const stage = event.target.closest("[data-carousel-open]");
      if (!stage || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const carousel = stage.closest(".media-carousel");
      const media = mediaMap.get(carousel.dataset.event);
      renderCarouselSlide(carousel, media, Number(carousel.dataset.index) + (event.key === "ArrowRight" ? 1 : -1));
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
    });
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

initialize();
