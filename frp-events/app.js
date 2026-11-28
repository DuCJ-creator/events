const CONFIG_URL = "data/events.json";
const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov"];
const DOCUMENT_EXTENSIONS = [".pdf"];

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

async function loadRepositoryTree(github) {
  const cacheKey = `frp-events-tree:${github.owner}/${github.repo}@${github.branch}`;
  const cached = sessionStorage.getItem(cacheKey);
  if (cached) return JSON.parse(cached);

  const response = await fetch(`https://api.github.com/repos/${github.owner}/${github.repo}/git/trees/${github.branch}?recursive=1`, {
    headers: { Accept: "application/vnd.github+json" }
  });
  if (!response.ok) throw new Error(`GitHub API ${response.status}`);
  const data = await response.json();
  const paths = data.tree.filter((item) => item.type === "blob").map((item) => item.path);
  try { sessionStorage.setItem(cacheKey, JSON.stringify(paths)); } catch { /* Storage is optional. */ }
  return paths;
}

function mediaForEvent(event, github, tree) {
  const repositoryMedia = tree
    .filter((path) => event.mediaFolders.some((folder) => path.startsWith(`${folder}/`)))
    .filter((path) => [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...DOCUMENT_EXTENSIONS].includes(extensionOf(path)))
    .map((path) => ({
      type: IMAGE_EXTENSIONS.includes(extensionOf(path)) ? "image" : VIDEO_EXTENSIONS.includes(extensionOf(path)) ? "video" : "document",
      title: readableName(path),
      url: rawUrl(github, path),
      sourcePath: path
    }));

  const youtubeMedia = event.youtubeUrls.map((url) => {
    const id = youtubeId(url);
    return id ? { type: "youtube", title: "YouTube 活動影片", url, id, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } : null;
  }).filter(Boolean);

  return [...youtubeMedia, ...repositoryMedia];
}

function eventMarkup(event, media) {
  const links = event.links.map((link) => `
    <a class="event-action${link.secondary ? " secondary" : ""}" href="${link.url}" target="_blank" rel="noopener noreferrer">
      ${link.label}<span aria-hidden="true">↗</span>
    </a>`).join("");

  const mediaMarkup = media.length
    ? media.slice(0, 9).map((item, index) => mediaCardMarkup(event, item, index)).join("")
    : `<div class="media-placeholder"><p><strong>影像即將登場</strong><br />將圖片、PDF 或影片放進這項活動的 GitHub 素材資料夾，這裡便會自動顯示。</p></div>`;

  return `
    <article class="event-section" id="${event.id}">
      <div class="event-copy">
        <span class="event-index">${event.index}</span>
        <h2>${event.titleZh}<span lang="en">${event.titleEn}</span></h2>
        <p>${event.description}</p>
        <div class="event-links">${links}</div>
      </div>
      <div class="media-panel">
        <div class="media-status"><span>Gallery / Resources</span><span>${media.length ? `${media.length} items` : "Awaiting media"}</span></div>
        <div class="media-grid">${mediaMarkup}</div>
      </div>
    </article>`;
}

function mediaCardMarkup(event, item, index) {
  const cover = item.type === "image" ? item.url : item.type === "youtube" ? item.thumbnail : null;
  const coverMarkup = cover
    ? `<img src="${cover}" alt="" loading="lazy" decoding="async" />`
    : `<div class="media-placeholder"><p>${item.type === "document" ? "PDF" : "VIDEO"}</p></div>`;
  const icon = item.type === "youtube" || item.type === "video" ? "▶" : item.type === "document" ? "PDF" : "+";
  return `
    <button class="media-card" type="button" data-event="${event.id}" data-media-index="${index}" aria-label="預覽 ${item.title}">
      ${coverMarkup}
      <span class="media-label"><strong>${item.title}</strong><span aria-hidden="true">${icon}</span></span>
    </button>`;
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
    const configResponse = await fetch(CONFIG_URL);
    if (!configResponse.ok) throw new Error("Unable to load event configuration");
    const config = await configResponse.json();
    let tree = [];
    let repositoryAvailable = true;
    try { tree = await loadRepositoryTree(config.github); } catch { repositoryAvailable = false; }

    const mediaMap = new Map();
    config.events.forEach((event) => mediaMap.set(event.id, mediaForEvent(event, config.github, tree)));
    root.innerHTML = config.events.map((event) => eventMarkup(event, mediaMap.get(event.id))).join("");
    root.setAttribute("aria-busy", "false");

    if (!repositoryAvailable) {
      root.insertAdjacentHTML("afterbegin", `<div class="error-state" role="status">活動頁面已載入，但目前無法同步 GitHub 圖片與文件。稍後重新整理即可再次嘗試。</div>`);
    }

    root.addEventListener("click", (event) => {
      const card = event.target.closest(".media-card");
      if (!card) return;
      const eventConfig = config.events.find((item) => item.id === card.dataset.event);
      const item = mediaMap.get(card.dataset.event)[Number(card.dataset.mediaIndex)];
      openMedia(item, eventConfig.titleZh, card);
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
