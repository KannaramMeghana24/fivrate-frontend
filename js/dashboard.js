// ========== CLOUDFLARE WORKERS API CONFIGURATION ==========
// Change this to your deployed Cloudflare Workers URL
const API_BASE_URL = window.location.hostname === "localhost"
  ? "http://localhost:8787"
  : "https://fivrate-api.your-account.workers.dev"; // TODO: replace with your Workers URL

// Monkey-patch fetch to route relative /api/* to Workers automatically
(function () {
  const originalFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      if (typeof input === "string") {
        if (input.startsWith("/api/")) {
          return originalFetch(API_BASE_URL + input, init);
        }
      } else if (input instanceof Request) {
        const url = input.url || "";
        if (url.startsWith("/api/")) {
          const newReq = new Request(API_BASE_URL + url, input);
          return originalFetch(newReq, init);
        }
      }
      return originalFetch(input, init);
    } catch (e) {
      return originalFetch(input, init);
    }
  };
})();

"use strict";


/* ---------------------------
   GLOBAL HELPERS (toast + skeletons)
---------------------------- */
function showToast(message, type = "info", ms = 1800) {
  const host = document.getElementById("toast");
  if (!host) return;
  const node = document.createElement("div");
  node.className = `toast-item ${type}`;
  node.textContent = message;
  host.appendChild(node);
  setTimeout(() => {
    node.style.transition = "opacity 160ms ease, transform 160ms ease";
    node.style.opacity = "0";
    node.style.transform = "translateY(-6px)";
    setTimeout(() => node.remove(), 200);
  }, ms);
}

function setFeedSkeleton(title = "Loading…") {
  const feed = document.getElementById("feedContent");
  if (!feed) return;
  feed.className = "";
  feed.innerHTML = `
    <div class="subject-card card">
      <h2 style="margin-top:0">${title}</h2>
      <div class="skel-row" style="margin-top:8px;">
        <div class="skeleton skel-lg"></div>
        <div class="skeleton"></div>
        <div class="skeleton"></div>
        <div class="skeleton skel-sm"></div>
      </div>
      <div class="hr"></div>
      <div class="skel-row">
        <div class="skeleton skel-lg"></div>
        <div class="skeleton"></div>
        <div class="skeleton skel-sm"></div>
      </div>
    </div>
  `;
}

// debounce
function debounce(fn, delay = 220) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), delay);
  };
}

// disambiguation-safe exact checker
async function wikiExactStatus(title) {
  if (!title || !title.trim()) return { exists: false, disambiguation: false };
  const url = `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(
    title
  )}&prop=pageprops&redirects=1&format=json&origin=*`;
  try {
    const res = await fetch(url);
    const data = await res.json();
    const pages = data?.query?.pages || {};
    const first = Object.values(pages)[0];
    const exists = !!first && !first.missing;
    const disambiguation = !!first?.pageprops?.disambiguation;
    return { exists, disambiguation };
  } catch (e) {
    console.error("wikiExactStatus failed:", e);
    return { exists: false, disambiguation: false };
  }
}

/* ---------------------------
   STATE
---------------------------- */
let currentEmail = "";
let currentSubjectName = "";
let currentSubjectId = null;
let currentSubjectDesc = "";
let currentSubjectWikiExact = false;              // whether selected title is an exact non-disambig wiki page
let currentSubjectVerifiedBy = null;              // 'wiki' | 'admin' | null
let searchSuggestions = [];                       // cached suggestions for search dropdown
let searchNextOffset = null;                      // pagination cursor from wiki
let searchQuery = "";                             // current search query
let searchLoadingMore = false;                    // avoid parallel loads
let recentSearches = [];

let currentReviews = [];
let currentAvgRating = 0;
let currentRating = 5.0;
let currentFlagReviewId = null;
let currentReviewSort = "recent";

function isDisambig(title = "", description = "") {
  const t = String(title).toLowerCase();
  const d = String(description).toLowerCase();
  if (/\(disambiguation\)\s*$/.test(t)) return true;
  if (/(disambiguation|may refer to|topics referred to by the same term)/i.test(d)) return true;
  return false;
}

// read stored email
function getStoredEmail() {
  return (
    (localStorage.getItem("username") || "").trim().toLowerCase() ||
    (localStorage.getItem("email") || "").trim().toLowerCase()
  );
}

/* ---------------------------
   INIT
---------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  const params = new URLSearchParams(window.location.search);
  currentEmail = params.get("email") || getStoredEmail();

  if (params.get("email")) {
    localStorage.setItem("username", currentEmail);
  }

  const emailEl = document.getElementById("profileEmail");
  const nameEl = document.getElementById("profileName");
  const avatarEl = document.getElementById("avatar");
  const topProfileIcon = document.getElementById("topProfileIcon");
  const topProfileBtn = document.getElementById("topProfileBtn");
  // Create Subject modal events
  const modal = document.getElementById("createSubjectModal");
  const btnClose = document.getElementById("createModalClose");
  const btnCancel = document.getElementById("createModalCancel");
  const btnSubmit = document.getElementById("createModalSubmit");
  const nameInput = document.getElementById("createSubjectNameInput");
  const descInput = document.getElementById("createSubjectDescInput");

  if (btnClose) btnClose.addEventListener("click", closeCreateModal);
  if (btnCancel) btnCancel.addEventListener("click", closeCreateModal);
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeCreateModal();
    });
  }

  if (btnSubmit) {
    btnSubmit.addEventListener("click", async () => {
      const subjectName = (nameInput?.value || "").trim();
      const subjectDesc = (descInput?.value || "").trim();
      if (!subjectName) {
        showToast("Subject name is required.", "warn");
        return;
      }
      currentSubjectName = subjectName;
      currentSubjectDesc = subjectDesc;

      // For manual create, check if it's actually a wiki exact page; if not, it will be unverified.
      try {
        const exact = await wikiExactStatus(currentSubjectName);
        currentSubjectWikiExact = !!(exact.exists && !exact.disambiguation);
      } catch {
        currentSubjectWikiExact = false;
      }

      closeCreateModal();
      await loadSubjectFromServer();   // will pass isWiki accordingly
      renderSubjectView();
      showToast("Subject created ?", "good");
    });
  }

  if (currentEmail) {
    if (emailEl) emailEl.textContent = currentEmail;
    const namePart = currentEmail.split("@")[0];
    const displayName = namePart || "Reviewer";
    const initial = (namePart || "R").charAt(0).toUpperCase();
    if (nameEl) nameEl.textContent = displayName;
    if (avatarEl) avatarEl.textContent = initial;
    if (topProfileIcon) topProfileIcon.textContent = initial || "?";
    if (topProfileBtn) {
      const label = `${displayName} - ${currentEmail}`;
      topProfileBtn.title = label.trim();
      topProfileBtn.setAttribute("aria-label", label.trim());
    }
  } else {
    if (nameEl) nameEl.textContent = "Welcome to Project R";
    if (emailEl) emailEl.textContent = "New here? Create an account to get started.";
    if (avatarEl) avatarEl.textContent = "??";
    if (topProfileIcon) topProfileIcon.textContent = "?";
    if (topProfileBtn) {
      topProfileBtn.title = "Profile";
      topProfileBtn.setAttribute("aria-label", "Profile");
    }
    const actions = document.querySelector(".profile-actions");
    if (actions) {
      actions.innerHTML = `
        <a class="btn-uniform" href="/index.html#signup">Sign up</a>
        <a class="btn-uniform" href="/index.html#login">Log in</a>
      `;
    }
    const panel = document.getElementById("activityPanel");
    if (panel) panel.style.display = "block";
  }
const searchInput = document.getElementById("searchInput");
  const debouncedSearch = debounce(handleSearchInput, 220);
  searchInput.addEventListener("input", debouncedSearch);
  searchInput.addEventListener("focus", debouncedSearch);
  searchInput.addEventListener("paste", (e) => {
    e.preventDefault();
    showToast("Pasting into search is disabled. Type to search.", "warn");
  });

  initFlagModal();
  initMobileDrawer();

  // preload activity counts on load
  if (typeof preloadActivityCounts === "function") preloadActivityCounts();
  loadNotifications();

  document.addEventListener("click", (e) => {
    const wrapper = document.querySelector(".search-wrapper");
    const suggestions = document.getElementById("suggestions");
    if (wrapper && suggestions && !wrapper.contains(e.target)) {
      suggestions.style.display = "none";
    }
  });

});

(async function handlePermalink() {
  const path = location.pathname || "";

  // /s/:subjectId ? open subject
  if (path.startsWith("/s/")) {
    const subjectId = decodeURIComponent(path.split("/s/")[1] || "");
    const params = new URLSearchParams(location.search || "");
    const fallbackName = params.get("name") || "";
    const fallbackDesc = params.get("desc") || "";
    if (subjectId) { await openSubjectById(subjectId, fallbackName, fallbackDesc); }
    return;
  }

  // /r/:reviewId ? find subject, open, then highlight review
  if (path.startsWith("/r/")) {
    const reviewId = decodeURIComponent(path.split("/r/")[1] || "");
    if (reviewId) {
      const metaRes = await fetch(`/api/reviews/${reviewId}/meta`);
      const meta = await metaRes.json();
      if (meta.success && meta.review?.subjectId) {
        await openSubjectById(meta.review.subjectId);
        highlightReview(reviewId);
      } else {
        showToast("Review not found.", "warn");
      }
    }
  }
})();

async function openSubjectById(subjectId, fallbackName = "", fallbackDesc = "") {
  setFeedSkeleton("Loading subject??I");
  const qs = new URLSearchParams();
  if (fallbackName) qs.set("name", fallbackName);
  if (fallbackDesc) qs.set("desc", fallbackDesc);
  const url = qs.toString()
    ? `/api/subjects/${encodeURIComponent(subjectId)}?${qs.toString()}`
    : `/api/subjects/${encodeURIComponent(subjectId)}`;

  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`status ${r.status}`);
    const data = await r.json();
    if (!data.success) throw new Error("api success=false");

    currentSubjectId   = data.subject.id;
    currentSubjectName = data.subject.name;
    currentAvgRating   = data.subject.avgRating || 0;
    currentSubjectVerifiedBy = data.subject.verifiedBy || null;
    const serverDesc = data.subject.description || data.subject.desc || "";
    if (serverDesc || fallbackDesc) {
      currentSubjectDesc = serverDesc || fallbackDesc;
    }

    await fetchReviewsForCurrentSubject();
    renderSubjectView();
  } catch (e) {
    console.error("openSubjectById failed:", e);
    if (fallbackName) {
      currentSubjectId = null;
      currentSubjectName = fallbackName;
      currentSubjectDesc = fallbackDesc || "";
      await loadSubjectFromServer();
      return;
    }
    showToast("Could not load subject.", "warn");
  }
}

function highlightReview(reviewId) {
  setTimeout(() => {
    const el = document.getElementById(`review-${reviewId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("flash-highlight");
    // begin fading after a moment
    setTimeout(() => el.classList.add("flash-dim"), 500);
    // remove highlight classes after ~10s
    setTimeout(() => el.classList.remove("flash-highlight", "flash-dim"), 10000);
  }, 100);
}


/* ---------------------------
   SEARCH & SUBJECT SELECTION
---------------------------- */
function normalize(str) {
  return (str || "").trim().toLowerCase();
}

async function handleSearchInput() {
  const inputEl = document.getElementById("searchInput");
  const suggestionsEl = document.getElementById("suggestions");
  const statusEl = document.getElementById("searchStatus");

  const raw = inputEl.value || "";
  const trimmed = raw.trim();

  if (!trimmed) {
    statusEl.textContent = "";
    statusEl.className = "search-status";
    await loadRecentSearches();
    renderRecentSuggestions();
    return;
  }

  statusEl.textContent = "";
  statusEl.className = "search-status";

  searchQuery = trimmed;
  searchSuggestions = [];
  searchNextOffset = null;
  searchLoadingMore = false;
  suggestionsEl.innerHTML = "";
  suggestionsEl.scrollTop = 0;

  await loadSuggestionsPage({ reset: true });
  renderSuggestions(trimmed);

  suggestionsEl.style.display = searchSuggestions.length ? "block" : "none";

  if (!suggestionsEl.dataset.scrollBound) {
    suggestionsEl.addEventListener("scroll", handleSuggestionScroll);
    suggestionsEl.dataset.scrollBound = "1";
  }
}

async function loadSuggestionsPage({ reset = false } = {}) {
  if (!searchQuery) return;
  if (!reset && (searchNextOffset === null || searchLoadingMore)) return;

  searchLoadingMore = true;
  try {
    const { items, nextOffset } = await wikiSearchWithDescriptions(searchQuery, {
      limit: 15,
      offset: reset ? 0 : searchNextOffset || 0,
    });

    const filtered = (items || []).filter(({ title, description, disambigFlag }) => {
      return !disambigFlag && !isDisambig(title, description);
    });

    const seen = new Set(searchSuggestions.map((s) => s.title.toLowerCase()));
    filtered.forEach((f) => {
      const key = f.title.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        searchSuggestions.push(f);
      }
    });

    searchNextOffset = nextOffset;
  } catch (e) {
    console.error("loadSuggestionsPage failed:", e);
  } finally {
    searchLoadingMore = false;
  }
}

function handleSuggestionScroll(e) {
  const el = e.target;
  const threshold = 60;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < threshold) {
    loadSuggestionsPage({ reset: false }).then(() => {
      renderSuggestions(searchQuery);
    });
  }
}

function renderSuggestions(queryText) {
  const suggestionsEl = document.getElementById("suggestions");
  if (!suggestionsEl) return;

  suggestionsEl.innerHTML = "";

  searchSuggestions.forEach(({ title, description }) => {
    const item = document.createElement("div");
    item.className = "suggestion-item";
    item.onclick = () => selectSubject(title);

    const content = document.createElement("div");
    content.className = "suggestion-content";

    const titleEl = document.createElement("div");
    titleEl.className = "suggestion-title";
    titleEl.textContent = title;
    content.appendChild(titleEl);

    if (description) {
      const descEl = document.createElement("div");
      descEl.className = "suggestion-desc";
      descEl.textContent = description;
      content.appendChild(descEl);
    }

    const icon = document.createElement("span");
    icon.className = "suggestion-icon";
    icon.textContent = ">";

    item.appendChild(content);
    item.appendChild(icon);
    suggestionsEl.appendChild(item);
  });

  const createItem = document.createElement("div");
  createItem.className = "suggestion-item suggestion-create";
  createItem.onclick = () => createNewSubjectPrompt(queryText);
  const label = document.createElement("div");
  label.className = "suggestion-label";
  const textSpan = document.createElement("span");
  textSpan.textContent = `Create new subject: "${queryText}"`;
  label.appendChild(textSpan);
  const icon = document.createElement("span");
  icon.className = "suggestion-icon";
  icon.textContent = "+";
  createItem.appendChild(label);
  createItem.appendChild(icon);
  createItem.style.order = "-1";
  suggestionsEl.insertBefore(createItem, suggestionsEl.firstChild);

  suggestionsEl.style.display = "block";
}

async function loadRecentSearches() {
  try {
    if (!currentEmail) {
      recentSearches = [];
      renderRecentSuggestions();
      return;
    }
    const r = await fetch(`/api/search/recent?username=${encodeURIComponent(currentEmail)}`);
    const data = await r.json();
    recentSearches = data?.items || [];
  } catch (e) {
    recentSearches = [];
  }
}

function renderRecentSuggestions() {
  const suggestionsEl = document.getElementById("suggestions");
  if (!suggestionsEl) return;
  if (!recentSearches.length) {
    suggestionsEl.style.display = "none";
    suggestionsEl.innerHTML = "";
    return;
  }
  suggestionsEl.innerHTML = `
    ${recentSearches.map((r) => `
      <div class="suggestion-item" data-recent="1">
        <div style="display:flex; align-items:center; gap:8px; width:100%; font-weight:400;">
          <span style="font-size:14px; color:#9ca3af;">&#x23F2;</span>
          <span class="suggestion-title" style="font-weight:400;">${escapeHtml(r.term)}</span>
        </div>
      </div>
    `).join("")}
  `;

  Array.from(suggestionsEl.querySelectorAll('.suggestion-item[data-recent="1"]')).forEach((el, idx) => {
    el.addEventListener("click", () => selectSubject(recentSearches[idx].term));
  });

  suggestionsEl.style.display = "block";
}

async function saveRecentSearch(term) {
  try {
    if (!currentEmail || !term) return;
    await fetch("/api/search/recent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: currentEmail, term })
    });
  } catch (e) {
    // silent
  }
}

async function createNewSubjectPrompt(name) {
  if (/\(disambiguation\)\s*$/i.test(name)) {
    showToast("That looks like a disambiguation title. Pick a specific subject.", "warn");
    return;
  }
  openCreateModal(name);
}

async function selectSubject(name) {
  currentSubjectName = name.trim();

  try {
    const exact = await wikiExactStatus(currentSubjectName);
    currentSubjectWikiExact = !!(exact.exists && !exact.disambiguation);
  } catch {
    currentSubjectWikiExact = false;
  }

  if (/\(disambiguation\)\s*$/i.test(currentSubjectName)) {
    const suggestionsEl = document.getElementById("suggestions");
    if (suggestionsEl) suggestionsEl.style.display = "none";
    currentSubjectId = null;
    currentSubjectDesc = "";
    showToast("That looks like a Wikipedia disambiguation page. Pick a specific subject.", "warn");
    return;
  }

  if (currentSubjectWikiExact) {
    const maybeDesc = await wikiFetchSummary(currentSubjectName);
    if (maybeDesc) currentSubjectDesc = maybeDesc;
  }

  const input = document.getElementById("searchInput");
  const suggestionsEl = document.getElementById("suggestions");
  const statusEl = document.getElementById("searchStatus");

  input.value = currentSubjectName;
  suggestionsEl.style.display = "none";
  statusEl.textContent = "";
  statusEl.className = "search-status";

  await loadSubjectFromServer();
}

/* ---------------------------
   BACKEND CALLS
---------------------------- */
async function loadSubjectFromServer() {
  try {
    setFeedSkeleton("Loading subject…");

    const payload = {
      name: currentSubjectName,
      username: currentEmail || undefined,
      description: currentSubjectDesc || undefined
    };
    // If we know it's a real wiki page, tag it so server marks green tick
    if (currentSubjectWikiExact) payload.isWiki = true;

    const res = await fetch("/api/subjects/search-or-create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

  const data = await res.json();
  if (!data.success) {
    console.error("Subject fetch error:", data);
    return;
  }

  currentSubjectId = data.subject.id;
  currentAvgRating = data.subject.avgRating || 0;
  currentSubjectVerifiedBy = data.subject.verifiedBy || null; // 'wiki' | 'admin' | null
  if (data.subject.name) currentSubjectName = data.subject.name;
  if (!currentSubjectDesc && currentSubjectWikiExact) {
    const fallback = await wikiFetchSummary(currentSubjectName);
    if (fallback) currentSubjectDesc = fallback;
  }
  if (currentEmail && currentSubjectName) {
    saveRecentSearch(currentSubjectName);
  }

  await fetchReviewsForCurrentSubject();
  renderSubjectView();
} catch (err) {
  console.error("loadSubjectFromServer failed:", err);
  }
}

async function fetchReviewsForCurrentSubject() {
  if (!currentSubjectId) {
    currentReviews = [];
    return;
  }

  try {
    const res = await fetch(`/api/subjects/${currentSubjectId}/reviews`);
    const data = await res.json();
    if (!data.success) {
      currentReviews = [];
      return;
    }

    currentReviews = data.reviews.map((r) => {
      const id = String(r.id || r._id || "").trim();
      const createdAtDate = r.createdAt ? new Date(r.createdAt) : null;
      return {
        id,
        text: r.text,
        rating: r.rating,
        createdAt: r.createdAt,
        createdAtTs: createdAtDate ? createdAtDate.getTime() : 0,
        createdAtLabel: formatTimestamp(r.createdAt),
        author: r.author || "Someone",
        upvotes: r.upvotes || 0,
        downvotes: r.downvotes || 0,
        flagCount: r.flagCount || 0,
        replies: (r.replies || []).map((rep) => ({
          text: rep.text,
          createdAtLabel: formatTimestamp(rep.createdAt),
          author: rep.author || "Someone",
        })),
      };
    });
  } catch (err) {
    console.error("fetchReviewsForCurrentSubject failed:", err);
    currentReviews = [];
  }
}

function formatTimestamp(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now - d;
  const diffMinutes = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);
  const diffWeeks = Math.floor(diffDays / 7);
  const diffMonths = Math.floor(diffDays / 30);
  const diffYears = Math.floor(diffDays / 365);

  if (diffMinutes < 1) return "a minute ago";
  if (diffMinutes < 3) return "few minutes ago";
  if (diffMinutes < 60) return `${diffMinutes} minutes ago`;
  if (diffHours === 1) return "an hour ago";
  if (diffHours < 24) return `${diffHours} hours ago`;
  if (diffDays === 1) return "a day ago";
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffWeeks === 1) return "a week ago";
  if (diffWeeks < 5) return `${diffWeeks} weeks ago`;
  if (diffMonths === 1) return "a month ago";
  if (diffMonths < 12) return `${diffMonths} months ago`;
  if (diffYears === 1) return "an year ago";
  return `${diffYears} years ago`;
}

/* ---------------------------
   RENDER SUBJECT VIEW + WRITE BOX
---------------------------- */
function renderSubjectView() {
  const container = document.getElementById("feedContent");

  if (!currentSubjectName) {
    container.className = "feed-placeholder";
    container.textContent = "After you pick a subject, its review page will appear here.";
    return;
  }

  container.className = "";

  const isUnverified = !currentSubjectVerifiedBy; // null
  const showValidateUI = isUnverified;

  syncSubjectPermalinkInAddressBar();

  // Editor block only when logged in
  const editorBlock = currentEmail
    ? `
      <div id="writeReviewCard" class="write-review-card">
        <div class="write-stars-row">
                    <div id="starContainer">
            <span class="star" data-star="1">&#9733;</span>
            <span class="star" data-star="2">&#9733;</span>
            <span class="star" data-star="3">&#9733;</span>
            <span class="star" data-star="4">&#9733;</span>
            <span class="star" data-star="5">&#9733;</span>
          </div>
          <span id="ratingValueText" class="rating-value">5.0 / 5.0</span>
        </div>
        <div class="rating-slider-wrapper">
          <input id="ratingSlider" class="rating-slider" type="range" min="1" max="5" step="0.1" value="5" />
        </div>

        <div class="write-textarea-wrapper">
          <textarea id="reviewText" class="write-textarea" placeholder="Type your Review..."></textarea>
          <div class="write-toolbar-row">
            <div class="write-toolbar"></div>
            <button id="writeReviewPost" class="write-post-btn">Post</button>
          </div>
          <div id="writeError" class="write-error"></div>
        </div>
      </div>
    `
    : "";

    container.innerHTML = `
    <div class="subject-card subject-layout">
      <div class="subject-header-row sticky-header">
        <div class="subject-title-block">
          <div class="subject-name">
            ${escapeHtml(currentSubjectName)}
            ${badgeSVG(currentSubjectVerifiedBy)}
          </div>
          ${currentSubjectDesc ? `<div class="subject-desc">${escapeHtml(currentSubjectDesc)}</div>` : ""}
        </div>

        <div class="validation-actions">
          <div class="subject-stars">
            ${renderStarsHTML(currentAvgRating || 0)}
          </div>
          <button id="shareSubjectButton" class="chip-btn btn-share-subject" type="button" aria-label="Share subject link">
            &#128279; Share
          </button>
          <select id="reviewSortSelect" class="chip-btn select-compact" aria-label="Sort reviews">
            <option value="recent">Most recent</option>
            <option value="upvoted">Most upvoted</option>
            <option value="downvoted">Most downvoted</option>
            <option value="ratingHigh">Rating: high to low</option>
            <option value="ratingLow">Rating: low to high</option>
          </select>
          ${showValidateUI ? "" : ""}
        </div>
      </div>

      <div class="subject-scroll">
        <div class="reviews-section-title">Reviews</div>
        <div class="review-list" id="reviewList">
      ${
            sortReviews(currentReviews, currentReviewSort).length === 0
              ? '<div class="review-empty">No reviews for this subject yet. Be the first to write one.</div>'
              : sortReviews(currentReviews, currentReviewSort).map((r) => `
                  <article class="review-card" id="review-${r.id}" data-review-id="${r.id}">
                    <div class="review-card-header">
                      <div>
                        <div class="review-author-line">
                          <span class="review-author">${escapeHtml(r.author)}</span>
                          <span class="review-time-dot">&middot;</span>
                          <span class="review-stars-inline">${renderStarsHTML(r.rating)}</span>
                          <span class="review-time-dot">&middot;</span>
                          <span class="review-time">${r.createdAtLabel}</span>
                        </div>
                      </div>
                    </div>
                    <div class="review-text" data-review-id="${r.id}">
                      <div class="review-text-truncate">${escapeHtml((r.text || "").trim())}</div>
                      <button class="review-expand-btn" data-review-id="${r.id}" style="display:none;" aria-label="Expand review">... Show more</button>
                    </div>

                    <div class="review-actions-row">
                      <button class="chip-btn btn-vote-up" data-review-id="${r.id}">&#9650; <span class="vote-count-up">${r.upvotes}</span></button>
                      <button class="chip-btn btn-vote-down" data-review-id="${r.id}">&#9660; <span class="vote-count-down">${r.downvotes}</span></button>
                      <button class="chip-btn btn-reply-toggle" data-review-id="${r.id}" aria-label="Comment">&#128172; <span class="reply-count">${(r.replies || []).length}</span></button>
                      <button class="chip-btn btn-share" data-review-id="${r.id}" aria-label="Share">&#128279;</button>
                    </div>

                    ${
                      r.replies && r.replies.length
                        ? `<div class="review-replies">
                            ${r.replies.map((rep) => `
                              <div class="reply-item">
                                <span class="reply-meta"><strong>${escapeHtml(rep.author)}</strong> &middot; ${rep.createdAtLabel}</span>
                                <div>${escapeHtml(rep.text)}</div>
                              </div>
                            `).join("")}
                           </div>`
                        : ""
                    }

                    <div class="review-reply-box" data-review-id="${r.id}" style="display:none;">
                      <textarea class="review-reply-input" placeholder="Write a quick comment..."></textarea>
                      <button class="review-reply-post-btn" data-review-id="${r.id}">Post comment</button>
                    </div>
                  </article>
                `).join("")
          }
        </div>

        <div class="write-footer">
          <button id="writeReviewToggle" class="write-review-toggle">
            <span aria-hidden="true">&#9998;</span><span>Write a review</span>
          </button>

          ${editorBlock}
        </div>
      </div>
    </div>
  `;

  // Button behavior:
  const toggleBtn = document.getElementById("writeReviewToggle");
  const card = document.getElementById("writeReviewCard");
  if (toggleBtn) {
    if (!currentEmail) {
      toggleBtn.addEventListener("click", () => {
        requireAuth("write a review");
      });
    } else if (card) {
      toggleBtn.addEventListener("click", () => {
        card.style.display = card.style.display === "block" ? "none" : "block";
      });
    }
  }

  const postBtn = document.getElementById("writeReviewPost");
  const validationBtn = document.getElementById("validationButton");
  const shareSubjectBtn = document.getElementById("shareSubjectButton");
  const sortSelect = document.getElementById("reviewSortSelect");
  const reviewTextEl = document.getElementById("reviewText");
  if (postBtn) postBtn.addEventListener("click", handlePostReview);
  if (validationBtn) validationBtn.addEventListener("click", handleValidationSubmit);
  if (shareSubjectBtn) shareSubjectBtn.addEventListener("click", shareSubject);
  if (sortSelect) {
    sortSelect.value = currentReviewSort;
    sortSelect.onchange = () => applyReviewSort(sortSelect.value);
  }
  if (reviewTextEl && !reviewTextEl.dataset.pasteBlocked) {
    reviewTextEl.addEventListener("paste", (e) => {
      e.preventDefault();
      showToast("Pasting into reviews is disabled. Please type your review.", "warn");
    });
    reviewTextEl.dataset.pasteBlocked = "1";
  }

  initRatingControls();
  initToolbar();
  initReviewActions();
}

/* ---------------------------
   RATING CONTROLS
---------------------------- */
function initRatingControls() {
  const stars = Array.from(document.querySelectorAll("#starContainer .star"));
  const slider = document.getElementById("ratingSlider");
  const valueText = document.getElementById("ratingValueText");
  if (!stars.length || !slider || !valueText) return;

  function apply(r) {
    currentRating = Math.min(5, Math.max(1, r));
    updateStarsDisplay(stars, currentRating);
    valueText.textContent = currentRating.toFixed(1) + " / 5.0";
    slider.value = String(currentRating);
  }

  stars.forEach((star, idx) => {
    const starValue = idx + 1;
    star.addEventListener("mouseenter", () => {
      updateStarsDisplay(stars, starValue);
      valueText.textContent = starValue.toFixed(1) + " / 5.0";
    });
    star.addEventListener("click", () => apply(starValue));
  });

  const starContainer = document.getElementById("starContainer");
  starContainer.addEventListener("mouseleave", () => {
    apply(currentRating);
  });

  slider.addEventListener("input", (e) => {
    const value = parseFloat(e.target.value);
    apply(value);
  });

  apply(5.0);
}

function updateStarsDisplay(stars, rating) {
  const full = Math.floor(rating);
  const hasHalf = rating - full >= 0.5;
  stars.forEach((star, index) => {
    if (index < full) {
      star.className = "star filled";
    } else if (index === full && hasHalf) {
      star.className = "star filled";
    } else {
      star.className = "star";
    }
  });
}

/* ---------------------------
   POST REVIEW
---------------------------- */
async function handlePostReview() {
  if (!requireAuth("write a review")) return;

  const textEl = document.getElementById("reviewText");
  if (textEl && !textEl.dataset.pasteBlocked) {
    textEl.addEventListener("paste", (e) => {
      e.preventDefault();
      showToast("Pasting into reviews is disabled. Please type your review.", "warn");
    });
    textEl.dataset.pasteBlocked = "1";
  }
  const errorEl = document.getElementById("writeError");
  const text = (textEl.value || "").trim();

  if (!text) {
    errorEl.textContent = "Please write something before posting.";
    return;
  }

  if (!currentSubjectId) {
    errorEl.textContent = "No subject selected.";
    return;
  }

  errorEl.textContent = "";

  try {
    const res = await fetch(`/api/subjects/${currentSubjectId}/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: currentEmail,
        rating: currentRating,
        text,
      }),
    });

    const data = await res.json();
    if (!data.success) {
      errorEl.textContent = data.message || "Could not post review.";
      return;
    }

    currentAvgRating = data.subject.avgRating || 0;
    await fetchReviewsForCurrentSubject();
    textEl.value = "";
    renderSubjectView();
    showToast("Review posted", "good");

    const card = document.getElementById("writeReviewCard");
    if (card) card.style.display = "block";
  } catch (err) {
    console.error("handlePostReview failed:", err);
    errorEl.textContent = "Server error. Try again later.";
  }
}

/* ---------------------------
   REVIEW ACTIONS (vote, reply, share, flag)
---------------------------- */
function initReviewActions() {
  document.querySelectorAll(".btn-vote-up").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!requireAuth("vote on reviews")) return;
      const reviewId = btn.getAttribute("data-review-id");
      await sendVote(reviewId, "up");
    });
  });

  document.querySelectorAll(".btn-vote-down").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!requireAuth("vote on reviews")) return;
      const reviewId = btn.getAttribute("data-review-id");
      await sendVote(reviewId, "down");
    });
  });

  document.querySelectorAll(".btn-reply-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!requireAuth("comment on reviews")) return;
      const reviewId = btn.getAttribute("data-review-id");
      const box = document.querySelector(
        `.review-reply-box[data-review-id="${reviewId}"]`
      );
      if (box) box.style.display = (box.style.display === "none" || !box.style.display) ? "block" : "none";
    });
  });

  document.querySelectorAll(".review-reply-post-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!requireAuth("comment on reviews")) return;
      const reviewId = btn.getAttribute("data-review-id");
      await postReply(reviewId);
    });
  });

  document.querySelectorAll(".btn-share").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await shareReview(btn.getAttribute("data-review-id"));
    });
  });

  document.querySelectorAll(".review-expand-btn").forEach((btn) => {
    const reviewId = btn.getAttribute("data-review-id");
    const card = btn.closest(".review-text");
    const truncate = card?.querySelector(".review-text-truncate");
    if (!truncate) return;
    // reset clamp to measure natural height
    truncate.classList.remove("clamp-5");
    const needsClamp = truncate.scrollHeight > truncate.clientHeight + 2;
    if (needsClamp) truncate.classList.add("clamp-5");
    btn.style.display = needsClamp ? "inline" : "none";
    btn.textContent = card?.classList.contains("expanded") ? "Show less" : "... Show more";

    btn.addEventListener("click", () => {
      if (!card) return;
      const expanded = card.classList.toggle("expanded");
      if (!expanded) truncate.classList.add("clamp-5");
      else truncate.classList.remove("clamp-5");
      btn.textContent = expanded ? "Show less" : "... Show more";
    });
  });
}

async function sendVote(reviewId, type) {
  try {
    await fetch(`/api/reviews/${reviewId}/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: currentEmail,
        type,
      }),
    });

    await fetchReviewsForCurrentSubject();
    renderSubjectView();
    showToast("Vote recorded", "info");
  } catch (err) {
    console.error("sendVote failed:", err);
  }
}

async function postReply(reviewId) {
  const box = document.querySelector(`.review-reply-box[data-review-id="${reviewId}"]`);
  if (!box) return;

  const textarea = box.querySelector(".review-reply-input");
  if (!textarea) return;

  const text = (textarea.value || "").trim();
  if (!text) {
    showToast("Write something before posting.", "warn");
    return;
  }

  try {
    const res = await fetch(`/api/reviews/${reviewId}/replies`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: currentEmail, text }),
    });

    const data = await res.json();
    if (!data.success) {
      showToast(data.message || "Could not post reply.", "warn");
      return;
    }

    textarea.value = "";
    await fetchReviewsForCurrentSubject();
    renderSubjectView();
    showToast("Comment posted", "good");
  } catch (err) {
    console.error("postReply failed:", err);
    showToast("Server error posting reply.", "warn");
  }
}

async function shareReview(reviewId) {
  // defensive: pull from the clicked button if reviewId wasn't passed
  if (!reviewId) {
    const btn = document.activeElement;
    reviewId = btn?.getAttribute?.("data-review-id") || "";
  }

  const url = reviewPermalink(reviewId);

  try {
    await navigator.clipboard?.writeText(url);
    showToast("Link copied: " + url, "info");
  } catch (err) {
    console.error("shareReview failed:", err);
    showToast("Could not copy link.", "warn");
  }
}
async function shareSubject() {
  if (!currentSubjectId) return;
  const url = subjectPermalink(currentSubjectId, currentSubjectName, currentSubjectDesc);

  try {
    await navigator.clipboard?.writeText(url);
    showToast("Link copied: " + url, "info");
  } catch (err) {
    console.error("shareSubject failed:", err);
    showToast("Could not copy link.", "warn");
  }
}

async function flagReview(reviewId, reason = "", details = "") {
  if (!reviewId) {
    showToast("Could not flag review.", "warn");
    return;
  }
  if (!isValidObjectId(reviewId)) {
    showToast("Could not flag review.", "warn");
    return;
  }
  try {
    const username = (currentEmail || getStoredEmail() || "").trim().toLowerCase();
    if (!username) {
      showToast("Please log in to flag reviews.", "warn");
      return;
    }
    const payload = { username };
    payload.reason = reason || "other";
    if (details) payload.details = details;

    const res = await fetch(`/api/reviews/${reviewId}/flag`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    let data = {};
    try {
      data = await res.json();
    } catch (err) {
      data = {};
    }

    if (!res.ok || !data.success) {
      const msg = (data && data.message) || `Could not flag review.`;
      console.error("flagReview failed", { reviewId, status: res.status, payload, data });
      showToast(`${msg} (status ${res.status})`, "warn");
      return;
    }

    showToast("Review flagged", "warn");
    await fetchReviewsForCurrentSubject();
    renderSubjectView();
  } catch (err) {
    console.error("flagReview failed:", err);
    showToast("Server error flagging review.", "warn");
  }
}

function initFlagModal() {
  const modal = document.getElementById("flagModal");
  if (!modal) return;
  const closeBtn = modal.querySelector(".flag-close");
  const cancelBtn = document.getElementById("flagCancel");
  const submitBtn = document.getElementById("flagSubmit");
  const detailsEl = document.getElementById("flagDetails");

  function hide() {
    modal.style.display = "none";
    currentFlagReviewId = null;
    if (detailsEl) detailsEl.value = "";
    modal.querySelectorAll("input[name='flagReason']").forEach((r) => { r.checked = false; });
  }

  if (closeBtn) closeBtn.addEventListener("click", hide);
  if (cancelBtn) cancelBtn.addEventListener("click", hide);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) hide();
  });

  if (submitBtn) {
    submitBtn.addEventListener("click", async () => {
      if (!currentFlagReviewId) { hide(); return; }
      const reasonEl = modal.querySelector("input[name='flagReason']:checked");
      const reason = reasonEl ? reasonEl.value : "";
      if (!reason) {
        showToast("Choose a reason to submit.", "warn");
        return;
      }
      const details = detailsEl ? (detailsEl.value || "").trim() : "";
      hide();
      await flagReview(currentFlagReviewId, reason, details);
    });
  }
}

function openFlagModal(reviewId, flagCount = 0) {
  const modal = document.getElementById("flagModal");
  if (!modal) return;
  currentFlagReviewId = reviewId;
  modal.style.display = "flex";
  const detailsEl = document.getElementById("flagDetails");
  if (detailsEl) detailsEl.value = "";
  modal.querySelectorAll("input[name='flagReason']").forEach((r) => { r.checked = false; });
  const header = modal.querySelector(".flag-modal-header h3");
  if (header) header.textContent = `Flag review${flagCount ? ` (current flags: ${flagCount})` : ""}`;
}

/* ---------------------------
   VALIDATION BUTTON
---------------------------- */
function handleValidationSubmit() {
  const btn = document.getElementById("validationButton");
  const msg = document.getElementById("validationMsg");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Submitted";
  }
  if (msg) {
    msg.textContent = "This subject has been submitted to the admin for validation.";
  }
  showToast("Submitted for validation ?", "good");
}

/* ---------------------------
   STARS RENDER
---------------------------- */
function renderStarsHTML(rating) {
  rating = rating || 0;
  const full = Math.floor(rating);
  const hasHalf = rating - full >= 0.5;
  let html = "";
  for (let i = 0; i < 5; i++) {
    if (i < full) html += '<span class="star small filled">&#9733;</span>';
    else if (i === full && hasHalf) html += '<span class="star small filled">&#9733;</span>';
    else html += '<span class="star small">&#9733;</span>';
  }
  const number = `<span class="star-number">${rating.toFixed(1)}</span>`;
  return `<span class="stars-only">${html}</span>${number}`;
}

/* ---------------------------
   TOOLBAR
---------------------------- */
function initToolbar() {
  const buttons = document.querySelectorAll(".write-toolbar span[data-action]");
  const textarea = document.getElementById("reviewText");
  if (!buttons.length || !textarea) return;

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      applyToolbarAction(textarea, btn.dataset.action);
    });
  });
}

function applyToolbarAction(textarea, action) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const value = textarea.value;
  const selected = value.slice(start, end);

  function replace(newText) {
    textarea.value = value.slice(0, start) + newText + value.slice(end);
    textarea.focus();
    textarea.selectionStart = start;
    textarea.selectionEnd = start + newText.length;
  }

  if (action === "bold") {
    replace(`**${selected || "bold text"}**`);
  } else if (action === "italic") {
    replace(`*${selected || "italic text"}*`);
  } else if (action === "link") {
    const url = prompt("Enter URL:", "https://");
    if (!url) return;
    const label = selected || "link text";
    replace(`[${label}](${url})`);
  } else if (action === "bullet") {
    const lines = (selected || "bullet item")
      .split("\n")
      .map((l) => (l ? "- " + l : l))
      .join("\n");
    replace(lines);
  } else if (action === "number") {
    const lines = (selected || "numbered item")
      .split("\n")
      .map((l, idx) => (l ? `${idx + 1}. ${l}` : l))
      .join("\n");
    replace(lines);
  }
}

/* ---------------------------
   HELPERS
---------------------------- */
function escapeHtml(str) {
  return (str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function requireAuth(actionLabel = "do this") {
  if (currentEmail) return true;
  showToast(`Please log in to ${actionLabel}.`, "warn");
  setTimeout(() => { window.location.href = "/index.html#signup"; }, 450);
  return false;
}

function subjectPermalink(subjectId, name = "", desc = "") {
  const qs = new URLSearchParams();
  if (name) qs.set("name", name);
  if (desc) qs.set("desc", desc);
  const query = qs.toString();
  return `${location.origin}/s/${encodeURIComponent(subjectId)}${query ? `?${query}` : ""}`;
}
function reviewPermalink(reviewId) {
  return `${location.origin}/r/${encodeURIComponent(reviewId)}`;
}

function isValidObjectId(id) {
  return typeof id === "string" && /^[a-fA-F0-9]{24}$/.test(id);
}

function syncSubjectPermalinkInAddressBar() {
  if (!currentSubjectId) return;
  const path = location.pathname || "";
  // don't override review deep links
  if (path.startsWith("/r/")) return;
  const target = new URL(subjectPermalink(currentSubjectId, currentSubjectName, currentSubjectDesc));
  const desired = target.pathname + target.search;
  const current = (location.pathname || "") + (location.search || "");
  if (current !== desired) {
    history.replaceState({}, "", desired);
  }
}


function goToProfile() {
  const email = (currentEmail || getStoredEmail() || "").trim().toLowerCase();
  if (!email) {
    window.location.href = "/index.html#signup";
    return;
  }
  window.location.href = `/profile?email=${encodeURIComponent(email)}`;
}

function logout() {
  localStorage.removeItem("username");
  localStorage.removeItem("email");
  window.location.href = "/index.html#login";
}

// wiki helpers
async function wikiFetchSummary(title) {
  if (!title || !title.trim()) return "";
  try {
    const r = await fetch(`/api/wiki/summary?title=${encodeURIComponent(title)}`);
    const j = await r.json();
    return j && j.success && j.description ? j.description : "";
  } catch {
    return "";
  }
}

async function wikiSearchWithDescriptions(query, opts = {}) {
  if (!query || !query.trim()) return { items: [], nextOffset: null };
  const limit = typeof opts === "number" ? opts : opts.limit || 10;
  const offset = typeof opts === "number" ? 0 : opts.offset || 0;
  const r = await fetch(`/api/wiki/search?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}`);
  const data = await r.json();
  if (!data.success) return { items: [], nextOffset: null };
  const items = (data.results || []).map((x) => ({
    title: x.title,
    description: x.description || "",
    disambigFlag: !!x.isDisambig,
  }));
  return { items, nextOffset: data.nextOffset ?? null };
}

// Create Subject Modal helpers
function openCreateModal(prefillName, prefillDesc = "") {
  const m = document.getElementById("createSubjectModal");
  const nameInput = document.getElementById("createSubjectNameInput");
  const descInput = document.getElementById("createSubjectDescInput");
  if (!m || !nameInput || !descInput) return;
  nameInput.value = prefillName || "";
  descInput.value = prefillDesc || "";
  m.style.display = "flex";
  setTimeout(() => descInput.focus(), 10);
}

function closeCreateModal() {
  const m = document.getElementById("createSubjectModal");
  if (m) m.style.display = "none";
}

/* ---------------------------
   NAVIGATION (Home only)
---------------------------- */
function initMobileDrawer() {
  const sidebar = document.querySelector(".sidebar");
  const scrim = document.getElementById("mobileScrim");
  const btn = document.getElementById("mobileMenuBtn");
  if (!sidebar || !scrim || !btn) return;

  const mq = window.matchMedia("(max-width: 720px)");

  const close = () => {
    sidebar.classList.remove("open");
    scrim.classList.remove("active");
    document.body.classList.remove("mobile-lock");
    btn.setAttribute("aria-expanded", "false");
  };

  const open = () => {
    sidebar.classList.add("open");
    scrim.classList.add("active");
    document.body.classList.add("mobile-lock");
    btn.setAttribute("aria-expanded", "true");
  };

  const toggle = () => {
    if (sidebar.classList.contains("open")) close();
    else open();
  };

  btn.addEventListener("click", toggle);
  scrim.addEventListener("click", close);

  Array.from(sidebar.querySelectorAll(".nav-item, .sidebar-actions button, .sidebar a")).forEach((el) => {
    el.addEventListener("click", () => {
      if (mq.matches) close();
    });
  });

  const handleResize = () => {
    if (!mq.matches) close();
  };
  mq.addEventListener("change", handleResize);
  window.addEventListener("resize", debounce(handleResize, 150));
}

function setActiveNav(id) {
  document.querySelectorAll(".nav-item").forEach((btn) => btn.classList.remove("active"));
  const el = document.getElementById(id);
  if (el) el.classList.add("active");
}

if (document.getElementById("navHome")) {
  document.getElementById("navHome").addEventListener("click", () => {
    setActiveNav("navHome");
    const feed = document.getElementById("feedContent");
    if (!feed) return;
    feed.className = "feed-placeholder";
    feed.innerHTML = `
      Search a subject above to view or write reviews.
      You can also create a new subject if it's not in the list.
    `;
  });
}

/* ---------------------------
   ACTIVITY PANEL (right side)
---------------------------- */
(function initActivityPanel() {
  const panel = document.getElementById("activityPanel");
  const list = document.getElementById("activityListPanel");
  if (list) list.classList.add("activity-list");

  async function handleTabClick(tabEl) {
    if (!panel || !list) return;
    const tabs = panel.querySelectorAll(".actTab");
    tabs.forEach(t => t.classList.remove("active"));
    tabEl.classList.add("active");
      list.innerHTML = `<div class="review-card">Loading…</div>`;
    try {
      const type = tabEl.dataset.tab;
      const res = await fetch(`/api/activity/${type}?email=${encodeURIComponent(currentEmail || "")}`);
      const data = await res.json();
      const count = Array.isArray(data.items) ? data.items.length : 0;
      setTabCount(tabEl, count);
      if (!data.success || !data.items || count === 0) {
        list.innerHTML = `<div class="review-card">No items found.</div>`;
        return;
      }
      list.innerHTML = data.items.map((item) => renderActivityItem(type, item)).join("");
    } catch (e) {
      console.error(e);
      list.innerHTML = `<div class="review-card">Could not load activity.</div>`;
    }
  }

  function wireTabs() {
    if (!panel) return;
    panel.querySelectorAll(".actTab").forEach(tab => {
      tab.dataset.baseLabel = (tab.textContent || "").trim();
      tab.addEventListener("click", () => handleTabClick(tab));
    });
    // load counts for all tabs upfront
    loadAllActivityCounts(panel);
  }

  function setTabCount(tabEl, count) {
    const base = tabEl.dataset.baseLabel || (tabEl.textContent || "").replace(/\s*\(\d+\)$/, "");
    tabEl.dataset.baseLabel = base;
    tabEl.textContent = `${base} (${count})`;
  }

  async function loadAllActivityCounts(panelEl) {
    const tabs = Array.from(panelEl.querySelectorAll(".actTab"));
    await Promise.all(tabs.map(async (tab) => {
      try {
        const type = tab.dataset.tab;
        const res = await fetch(`/api/activity/${type}?email=${encodeURIComponent(currentEmail || "")}`);
        const data = await res.json();
        const count = Array.isArray(data.items) ? data.items.length : 0;
        setTabCount(tab, count);
      } catch (e) {
        console.error("loadAllActivityCounts failed:", e);
        setTabCount(tab, 0);
      }
    }));
  }

  wireTabs();
  window.preloadActivityCounts = () => loadAllActivityCounts(panel);
})();

function renderActivityItem(type, item) {
  const safe = (s) => String(s || "").replace(/</g, "&lt;");
  const subjectId = item.subjectId || item.id;
  const rawName = item.name || item.subjectName || "";
  const rawDesc = item.description || item.subjectDescription || "";
  const name = safe(item.name || item.subjectName || "(subject)");
  const desc = safe(item.description || item.subjectDescription || "");
  const badge = badgeSVG(item.verifiedBy || item.subjectVerifiedBy || null);
  const rating = typeof item.rating === "number" ? item.rating : item.avgRating;
  const ratingHtml = rating ? `<span class="mini-stars">${renderStarsHTML(rating)}</span>` : "";
  const countHtml = item.ratingCount ? `<span class="activity-count">${item.ratingCount} reviews</span>` : "";
  const dateHtml = item.createdAt ? `<span class="activity-date">${formatTimestamp(item.createdAt)}</span>` : "";
  const href = subjectId ? subjectPermalink(subjectId, rawName, rawDesc) : "#";
  const rawText = item.text || "";
  const snippet = rawText ? safe(rawText).slice(0, 160) + (rawText.length > 160 ? "…" : "") : "";
  const body = snippet ? `<div class="activity-text">${snippet}</div>` : "";

  return `
    <a class="review-card activity-item" href="${href}">
      <div class="activity-title">
        <span>${name}</span>
        ${badge}
      </div>
      ${desc ? `<div class="activity-desc">${desc}</div>` : ""}
      ${body}
      <div class="activity-meta">
        ${ratingHtml}
        ${countHtml}
        ${dateHtml}
      </div>
    </a>
  `;
}

/* ---------------------------
   NOTIFICATIONS
---------------------------- */
async function loadNotifications() {
  const list = document.getElementById("notificationList");
  const panel = document.getElementById("notificationPanel");
  if (!list || !panel) return;
  list.innerHTML = `<div class="review-card">Loading notifications.</div>`;
  try {
    const res = await fetch(`/api/activity/notifications?email=${encodeURIComponent(currentEmail || "")}`);
    const data = await res.json();
    if (!data.success) throw new Error("success=false");
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      list.innerHTML = `<div class="review-card">No notifications yet.</div>`;
      return;
    }
    list.innerHTML = items.map(renderNotificationItem).join("");
  } catch (e) {
    console.error("loadNotifications failed:", e);
    list.innerHTML = `<div class="review-card">Could not load notifications.</div>`;
  }
}

function renderNotificationItem(n) {
  const actor = escapeHtml(n.actor || "Someone");
  const type = escapeHtml(n.typeLabel || "Update");
  const message = escapeHtml(n.message || `${actor} interacted with your review.`);
  const snippet = n.snippet ? escapeHtml(n.snippet) : "";
  const when = n.createdAt ? formatTimestamp(n.createdAt) : "";
  const href = n.reviewId ? reviewPermalink(n.reviewId) : "#";

  return `
    <a class="review-card notification-item" href="${href}">
      <div class="notification-row">
        <span class="notification-actor">${actor}</span>
        <span class="notification-dot">•</span>
        <span class="notification-type">${type}</span>
        ${when ? `<span class="notification-time">${when}</span>` : ""}
      </div>
      <div class="notification-title">${message}</div>
      ${snippet ? `<div class="notification-body">${snippet}</div>` : ""}
    </a>
  `;
}

/* ---------------------------
   BADGES
---------------------------- */
function badgeSVG(kind) {
  // kind: 'wiki' | 'admin' | null
  if (kind === "wiki") {
    return `
      <span class="verified-icon" title="Verified (Wikipedia)">
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <circle cx="10" cy="10" r="9" fill="white" stroke="#d1d5db" stroke-width="1" />
          <path d="M6 10.3l2.5 2.5L14 7.5" stroke="#16a34a" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
    `;
  }
  if (kind === "admin") {
    return `
      <span class="verified-icon" title="Verified (Admin)">
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <circle cx="10" cy="10" r="9" fill="white" stroke="#d1d5db" stroke-width="1" />
          <path d="M6 10.3l2.5 2.5L14 7.5" stroke="#2563eb" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
    `;
  }
  // unverified
  return "";
}





















function sortReviews(list, order = "recent") {
  const arr = Array.isArray(list) ? [...list] : [];
  if (order === "upvoted") {
    arr.sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0));
  } else if (order === "downvoted") {
    arr.sort((a, b) => (b.downvotes || 0) - (a.downvotes || 0));
  } else if (order === "ratingHigh") {
    arr.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  } else if (order === "ratingLow") {
    arr.sort((a, b) => (a.rating || 0) - (b.rating || 0));
  } else {
    arr.sort((a, b) => (b.createdAtTs || 0) - (a.createdAtTs || 0));
  }
  return arr;
}

function applyReviewSort(order, rerender=true) {
  currentReviewSort = order || "recent";
  currentReviews = sortReviews(currentReviews, currentReviewSort);
  if (rerender) renderSubjectView();
}





