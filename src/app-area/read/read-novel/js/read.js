/* #region  Initialize */
var global = {
    currentParagraph: 0,
    isAutoScrolling: false,
    windowHeight: document.documentElement.clientHeight,
    timer: null,
    ttsLanguage: null,
    utter: null
};

function ensureChaptersPerPageInUrl() {
    const urlParams = new URLSearchParams(window.location.search);
    const currentChaptersPerPage = urlParams.get('chaptersPerPage');

    // If the parameter is already in the URL, do nothing
    if (currentChaptersPerPage) {
        return false;
    }

    // Get the user's saved preference from localStorage (default to '1')
    const savedChaptersPerPage = localStorage.getItem('chaptersPerPage') || '1';

    // If the saved preference is '1' (the default), no need to redirect
    if (savedChaptersPerPage === '1') {
        return false;
    }

    // Add the chaptersPerPage parameter and redirect
    urlParams.set('chaptersPerPage', savedChaptersPerPage);
    window.location.search = urlParams.toString();
    return true;
}

$(document).ready(function () {
    if (ensureChaptersPerPageInUrl()) {
        return;
    }
    updateDefaultValues();
    initOffline();
    initializeValuesOnLoad();
    $('.modal').modal();
    $('.fixed-action-btn').floatingActionButton({
        hoverEnabled: false
    });
    $('.tooltipped').tooltip()
    enableKeydownEvents()
});

function initializeValuesOnLoad() {
    global.currentParagraph = 0;
    global.isAutoScrolling = false;
    global.windowHeight = document.documentElement.clientHeight;
    // NoSleep is only loaded on the read page, not the setup page.
    global.noSleep = typeof NoSleep !== 'undefined'
        ? new NoSleep()
        : { enabled: false, enable: function () {}, disable: function () {} }
    autoscrollIfEnabled();
    updateStateOfControlsBarPlayPauseButton();
}
/* #endregion */

/* #region  Setup Page */

$('#submit').click(() => {
    var settings = saveSettings();
    changePage(settings.url);
});

/* #endregion */

/* #region  Settings Modal */

$('#floating-settings-button').click(() => {
    stopAutoscroll();
});

function openModal() {
    refreshTTSVoiceOptions()
    updateDefaultValues()
    var element = document.getElementById("settings-modal")
    M.Modal.getInstance(element).open()
}

function refreshTTSVoiceOptions() {
    let englishVoices = getEnglishSpeechSynthesisVoices()
    let optionsMap = {}
    for (let voice of englishVoices) {
        if (voice.name != null && voice.voiceURI != null) {
            optionsMap[voice.name] = voice.voiceURI
        }
    }
    var selection = $("#text-to-speech-voice-select")
    selection.empty() // Remove old options 
    for (let key in optionsMap) {
        let value = optionsMap[key]
        let newOption = $("<option></option>")
            .attr("value", value)
            .text(key)
        selection.append(newOption)
    }

    let previouslyChosenVoiceURI = localStorage.getItem('selectedVoice')
    let matchedUserChosenVoice = englishVoices.filter(e => e.voiceURI === previouslyChosenVoiceURI)
    if (previouslyChosenVoiceURI != null && matchedUserChosenVoice.length > 0) {
        selection.val(previouslyChosenVoiceURI)
    }

    $('select').formSelect();
}

$('#autoscroll-read').click(() => {
    $('#autoscroll-text-to-speech').prop('checked', false);
    updateStateOfValues();
});

$('#autoscroll-text-to-speech').click(() => {
    $('#autoscroll-read').prop('checked', false);
    updateStateOfValues();
});

$('#apply').click(() => {
    var settings = saveSettings();
    if (settings.urlChanged) {
        changePage(settings.url);
        return;
    }
    // Turning use-cache off on a cache-rendered page reloads fresh online,
    // which is the escape hatch if the cached chapter looks wrong.
    if (!isOfflineUseCacheEnabled() && offlineState.fromCache && navigator.onLine) {
        window.location.reload();
        return;
    }
    autoscrollIfEnabled();
});

/* #endregion */

/* #region  Settings Persist */

function saveSettings() {
    var currentUrl = localStorage.getItem('currentPageLink');
    var settings = {
        url: $('#url').val(),
        autoloadNext: $('#autoload-next').is(':checked'),
        autoscrollRead: $('#autoscroll-read').is(':checked'),
        wordsPerMinute: $('#words-per-minute').val(),
        autoscrollTTS: $('#autoscroll-text-to-speech').is(':checked'),
        autoscrollTTSRate: $('#text-to-speech-rate').val(),
        selectedVoice: $("#text-to-speech-voice-select").val(),
        chaptersPerPage: $('#chapters-per-page').val()
    };
    settings.urlChanged = currentUrl !== settings.url;
    settings.wordsPerMinute = settings.wordsPerMinute <= 0 ? 270 : settings.wordsPerMinute;

    localStorage.setItem('currentPageLink', settings.url);
    localStorage.setItem('autoloadNext', settings.autoloadNext);
    localStorage.setItem('autoscroll-read', settings.autoscrollRead);
    localStorage.setItem('wordsPerMinute', settings.wordsPerMinute);
    localStorage.setItem('autoscrollTTS', settings.autoscrollTTS);
    localStorage.setItem('autoscrollTTSRate', settings.autoscrollTTSRate);
    localStorage.setItem('selectedVoice', settings.selectedVoice);
    localStorage.setItem('chaptersPerPage', settings.chaptersPerPage);
    // The offline toggles only exist in the reader settings modal;
    // don't let the setup page (which lacks them) turn them off.
    if ($('#offline-autosave').length) {
        localStorage.setItem('offlineAutoSave', $('#offline-autosave').is(':checked'));
    }
    if ($('#offline-use-cache').length) {
        localStorage.setItem('offlineUseCache', $('#offline-use-cache').is(':checked'));
        syncUseCacheSetting();
    }

    global.isAutoScrolling = settings.autoscrollRead || settings.autoscrollTTS;

    return settings;
}

function updateDefaultValues() {
    var autoloadNext = localStorage.getItem('autoloadNext') === null ? true : localStorage.getItem('autoloadNext') === 'true';
    $('#autoload-next').prop('checked', autoloadNext);
    $('#autoscroll-read').prop('checked', localStorage.getItem('autoscroll-read') === 'true');
    $('#words-per-minute').val(localStorage.getItem('wordsPerMinute'));
    $('#autoscroll-text-to-speech').prop('checked', localStorage.getItem('autoscrollTTS') === 'true');
    if (localStorage.getItem('autoscrollTTSRate')) {
        $('#text-to-speech-rate').val(localStorage.getItem('autoscrollTTSRate'))
    }
    if (localStorage.getItem('chaptersPerPage')) {
        $('#chapters-per-page').val(localStorage.getItem('chaptersPerPage'))
    } else {
        $('#chapters-per-page').val('1')
    }
    $('#offline-autosave').prop('checked', isOfflineAutoSaveEnabled());
    $('#offline-use-cache').prop('checked', isOfflineUseCacheEnabled());
    updateStateOfValues();
}

function updateStateOfValues() {
    var autoscrollRead = $('#autoscroll-read').is(':checked');
    var autoscrollTTS = $('#autoscroll-text-to-speech').is(':checked');
    $('#words-per-minute').prop('disabled', !autoscrollRead);
    $('#text-to-speech-rate').prop('disabled', !autoscrollTTS);
    $('#text-to-speech-voice-select').prop('disabled', !autoscrollTTS);
    $('#autoload-next').prop('disabled', !autoscrollRead && !autoscrollTTS);
}

/* #endregion */

/* #region  Auto Scroll Button Events */

$('#controls-bar-fast-rewind').click(() => {
    $('#controls-bar-fast-rewind-icon').animateCss('shift-left', null);
    stopAutoscroll();
    changeCurrentParagraph(global.currentParagraph - 1);
});

$('#controls-bar-play-pause').click(() => {
    if (global.isAutoScrolling) {
        stopAutoscroll();
    } else {
        global.isAutoScrolling = true;
        autoscrollIfEnabled();
    }
    updateStateOfControlsBarPlayPauseButton();
});

$('#controls-bar-fast-forward').click(() => {
    $('#controls-bar-fast-forward-icon').animateCss('shift-right', null);
    stopAutoscroll();
    changeCurrentParagraph(global.currentParagraph + 1);
});

$('.tap-to-scroll').click(() => {
    stopAutoscroll();
    pageDown();
});

function updateStateOfControlsBarPlayPauseButton() {
    const icon = $('#controls-bar-play-pause-icon');
    if (global.isAutoScrolling && icon.text() !== 'pause') {
        icon.animateCss('rotateOut', () => {
            icon.text('pause');
            icon.animateCss('rotateIn', null);
        });
    } else if (!global.isAutoScrolling && icon.text() !== 'play_arrow') {
        icon.animateCss('rotateOut', () => {
            icon.text('play_arrow');
            icon.animateCss('rotateIn', null);
        });
    }
}

/* #endregion */

/* #region  Auto Scroll */

function autoscrollIfEnabled() {
    const read = localStorage.getItem('autoscroll-read') === 'true';
    const tts = localStorage.getItem('autoscrollTTS') === 'true';
    $('#fixed-controls-bar-container').toggleClass('hide', !read && !tts);
    if (read) {
        autoscrollRead();
    } else if (tts) {
        autoscrollTTS();
    }
    updateStateOfControlsBarPlayPauseButton();
    if (global.isAutoScrolling && !global.noSleep.enabled) {
        global.noSleep.enable();
    }
}

function stopAutoscroll() {
    if (global.utter) {
        global.utter.onend = null;
    }
    global.isAutoScrolling = false;
    window.speechSynthesis.cancel();
    clearTimeout(global.timer);
    updateStateOfControlsBarPlayPauseButton();
    global.noSleep.disable();
}

/* #region  Auto Scroll Read */
function autoscrollRead() {
    var element = document.getElementById(`text-paragraph-${global.currentParagraph}`);
    if (element) {
        scrollToElement(element);

        if (global.isAutoScrolling) {
            var wpm = localStorage.getItem('wordsPerMinute');
            var numberOfWords = element.textContent.split(' ').length;
            var timeout = numberOfWords / (wpm / 60.0 / 1000.0);
            clearTimeout(global.timer);
            global.timer = setTimeout(() => {
                if (global.isAutoScrolling) {
                    changeCurrentParagraph(global.currentParagraph + 1);
                }
            }, timeout);
        }
    }
}
/* #endregion */

/* #region  Text To Speech */

function autoscrollTTS() {
    // list of languages is probably not loaded, wait for it
    if (window.speechSynthesis.getVoices().length == 0) {
        window.speechSynthesis.onvoiceschanged = loadTextToSpeechLanguage();
    }
    else {
        // languages list available, no need to wait
        loadTextToSpeechLanguage()
    }
}

function loadTextToSpeechLanguage() {
    let userChosenVoiceURI = getUserSelectedVoiceURI()
    let englishVoices = getEnglishSpeechSynthesisVoices()

    if (englishVoices.length === 0) {
        return
    }

    let matchedUserChosenVoice = englishVoices.filter(e => e.voiceURI === userChosenVoiceURI)
    let selectedVoice = matchedUserChosenVoice.length == 0 ? englishVoices[0] : matchedUserChosenVoice[0]
    global.ttsLanguage = selectedVoice
    textToSpeech()
}

function getEnglishSpeechSynthesisVoices() {
    var availableVoices = window.speechSynthesis.getVoices();
    var englishVoices = availableVoices.filter(e => e.lang.includes('en'))
    return englishVoices
}

function getUserSelectedVoiceURI() {
    return localStorage.getItem('selectedVoice')
}

function textToSpeech() {
    var element = document.getElementById(`text-paragraph-${global.currentParagraph}`);
    if (element) {
        scrollToElement(element);

        if (global.isAutoScrolling) {
            // new SpeechSynthesisUtterance object
            var utter = new SpeechSynthesisUtterance();
            utter.rate = getTTSRateForSpeechSynthesisUtterance();
            utter.pitch = 1;
            utter.text = element.textContent;
            utter.voice = global.ttsLanguage;

            // event after text has been spoken
            utter.onend = function () {
                global.utter = null;
                if (global.isAutoScrolling) {
                    changeCurrentParagraph(global.currentParagraph + 1);
                }
            }

            // speak
            window.speechSynthesis.speak(utter);
            global.utter = utter;
        }
    }
}

function getTTSRateForSpeechSynthesisUtterance() {
    var userVisibleRate = parseFloat(localStorage.getItem('autoscrollTTSRate'));   // UI displays numbers 1 through 7
    var speechSynthesisRate = 1.0;                                      // Convert to rate between 1.0 to 1.6
    userVisibleRate -= 1.0;
    userVisibleRate /= 10.0;
    speechSynthesisRate += userVisibleRate;
    return speechSynthesisRate;
}

/* #endregion */

/* #region  Auto Scroll Events */

function pageDown() {
    var scrollByAmount = global.windowHeight * 0.90;
    $('html, body').animate({
        scrollTop: `+=${scrollByAmount}`
    }, 400);
}

function changePage(url) {
    // Encode so chapter URLs containing & survive as a single url param
    // (also what the offline IndexedDB lookup reads back).
    let href = `?url=${encodeURIComponent(url)}`
    const bookmarkId = $('#read-bookmark-id').val()
    if (bookmarkId) {
        href += `&bookmark=${bookmarkId}`
    }
    const chaptersPerPage = localStorage.getItem('chaptersPerPage') || '1'
    href += `&chaptersPerPage=${chaptersPerPage}`
    window.location.href = href;
}

function scrollToElement(element) {
    $(element).addClass('active-paragraph');
    $('html, body').animate({
        scrollTop: $(element).offset().top - global.windowHeight / 2.5
    }, 400);
}

function changeCurrentParagraph(newParagraph) {
    var element = $(`#text-paragraph-${newParagraph}`);
    if (element.length) {
        $(`#text-paragraph-${global.currentParagraph}`).removeClass('active-paragraph');
        global.currentParagraph = newParagraph;
        autoscrollIfEnabled();
    } else if (newParagraph > 0) {
        stopAutoscroll();
        if (localStorage.getItem('autoloadNext') === 'true') {
            var goToNextPage = function () {
                $('#nextpage-preloader').show();
                clearTimeout(global.timer);
                global.timer = setTimeout(() => {
                    $('#next-page-button').click();
                }, 3000);
            };
            var nextPageUrl = $('#next-page-url').val();
            if (!navigator.onLine && nextPageUrl && window.ReadNovelOffline) {
                // Offline, only auto-advance into a chapter we actually have.
                window.ReadNovelOffline.getChapter(nextPageUrl)
                    .then(function (chapter) {
                        if (chapter) {
                            goToNextPage();
                        } else {
                            showOfflineBadge('Next chapter is not downloaded');
                        }
                    })
                    .catch(function () { /* stay on this page */ });
            } else {
                goToNextPage();
            }
        }
    }
}

/* #endregion */

/* #endregion */

/* #region  Page Navigation */

function nextPageClicked(url) {
    localStorage.setItem('currentPageLink', url);
    changePage(url);
}

function enableKeydownEvents() {
    $(document).bind("keydown", function (e) {
        var key = e.originalEvent.code
        switch (key) {
            case 'ArrowRight':
                const nextPageUrl = $('#next-page-url').val()
                if (nextPageUrl) {
                    nextPageClicked(nextPageUrl)
                }
                break
            case 'ArrowLeft':
                history.back()
                break
            default:
                // No-op
                break
        }
    })
}

/* #endregion */
/* #region  Offline Downloads (IndexedDB rolling window + download-ahead) */

var offlineState = {
    chapters: [],
    seriesKey: '',
    bookmark: '',
    currentUrl: '',
    nextPageLink: '',
    downloading: false,
    cancelDownload: false,
    fromCache: false
};

function isOfflineAutoSaveEnabled() {
    // Default on; only an explicit 'false' disables it.
    return localStorage.getItem('offlineAutoSave') !== 'false';
}

function isOfflineUseCacheEnabled() {
    // Default on; only an explicit 'false' disables it. When off, online
    // navigations always fetch fresh; offline still uses downloaded copies.
    return localStorage.getItem('offlineUseCache') !== 'false';
}

function syncUseCacheSetting() {
    // Mirror the toggle into Cache Storage for the service worker, which
    // cannot read localStorage when deciding cache-first navigations.
    if (!('caches' in window)) {
        return Promise.resolve();
    }
    return caches.open('read-novel-settings-v1')
        .then(function (cache) {
            return cache.put(
                '/read-novel/use-cache-setting',
                new Response(String(isOfflineUseCacheEnabled()), {
                    headers: { 'Content-Type': 'text/plain' }
                })
            );
        })
        .catch(function () { /* setting still applies via localStorage UI */ });
}

function syncBookmarkProgressFromCache() {
    if (!navigator.onLine || !offlineState.bookmark || offlineState.chapters.length === 0) {
        return;
    }
    fetch('/read-novel/api/bookmark-progress', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            bookmark: offlineState.bookmark,
            url: offlineState.currentUrl,
            title: offlineState.chapters[0].title || '',
            nextPageLink: offlineState.nextPageLink || ''
        })
    }).catch(function () { /* bookmark catches up on next online page load */ });
}

function offlineStore() {
    return (window.ReadNovelOffline && window.ReadNovelOffline.isSupported())
        ? window.ReadNovelOffline
        : null;
}

function registerOfflineServiceWorker() {
    if (!('serviceWorker' in navigator)) {
        return;
    }
    // Scope '/read-novel' (allowed by the Service-Worker-Allowed header)
    // so the bare /read-novel page is controlled too.
    navigator.serviceWorker.register('/read-novel/sw.js', { scope: '/read-novel' })
        .catch(function (error) {
            console.warn('Offline service worker registration failed', error);
        });
}

function seriesKeyForChapter(url, bookmark) {
    if (bookmark) {
        return 'bookmark:' + bookmark;
    }
    try {
        return new URL(url).origin;
    } catch (error) {
        return 'unknown';
    }
}

function parseEmbeddedChapters() {
    var element = document.getElementById('embedded-chapters');
    if (!element) {
        return null;
    }
    try {
        return JSON.parse(element.textContent);
    } catch (error) {
        return null;
    }
}

function initOffline() {
    registerOfflineServiceWorker();
    syncUseCacheSetting();
    bindOfflineControls();

    var params = new URLSearchParams(window.location.search);
    var urlParam = params.get('url');
    var embedded = parseEmbeddedChapters();

    if (embedded && embedded.chapters && embedded.chapters.length > 0) {
        // Normal server-rendered page: remember position and maintain the
        // auto-save rolling window around these chapters.
        offlineState.chapters = embedded.chapters;
        offlineState.seriesKey = embedded.seriesKey || seriesKeyForChapter(urlParam, embedded.bookmark);
        offlineState.bookmark = embedded.bookmark || '';
        offlineState.currentUrl = urlParam || embedded.chapters[0].url;
        offlineState.nextPageLink = embedded.chapters[embedded.chapters.length - 1].nextPageLink || '';
        rememberOfflinePosition(offlineState.currentUrl, offlineState.bookmark);
        updateOfflineStatus();
        if (isOfflineAutoSaveEnabled()) {
            maintainRollingWindow(offlineState.chapters, offlineState.seriesKey)
                .catch(function (error) { console.warn('Auto-save window failed', error); });
        }
        return;
    }

    if (urlParam && document.getElementById('chapters-container')) {
        // Cache-first shell, offline shell, or online fetch failure:
        // render from IndexedDB if we have the chapter.
        offlineState.bookmark = params.get('bookmark') || (embedded && embedded.bookmark) || '';
        offlineState.currentUrl = urlParam;
        offlineState.seriesKey = (embedded && embedded.seriesKey && embedded.seriesKey !== 'unknown')
            ? embedded.seriesKey
            : seriesKeyForChapter(urlParam, offlineState.bookmark);
        $('#read-bookmark-id').val(offlineState.bookmark);

        var chaptersPerPage = parseInt(params.get('chaptersPerPage'))
            || parseInt(localStorage.getItem('chaptersPerPage')) || 1;
        chaptersPerPage = Math.min(Math.max(chaptersPerPage, 1), 5);
        var fetchFailed = !!(embedded && embedded.fetchFailed);

        renderChaptersFromCache(urlParam, chaptersPerPage).then(function (rendered) {
            if (rendered) {
                offlineState.fromCache = true;
                rememberOfflinePosition(urlParam, offlineState.bookmark);
                showOfflineBadge(fetchFailed
                    ? 'Could not fetch online — reading downloaded copy'
                    : 'Reading from downloaded copy');
                // Cache-rendering bypasses the server page that normally
                // updates bookmark progress and tops up the rolling window.
                syncBookmarkProgressFromCache();
                if (isOfflineAutoSaveEnabled()) {
                    maintainRollingWindow(offlineState.chapters, offlineState.seriesKey)
                        .catch(function (error) { console.warn('Auto-save window failed', error); });
                }
            } else {
                showChapterNotAvailable(fetchFailed);
            }
            updateOfflineStatus();
        });
        return;
    }

    // Setup page.
    updateOfflineStatus();
}

function rememberOfflinePosition(url, bookmark) {
    if (url) {
        localStorage.setItem('currentPageLink', url);
    }
    if (bookmark) {
        localStorage.setItem('offlineBookmarkId', bookmark);
    } else {
        localStorage.removeItem('offlineBookmarkId');
    }
}

function bindOfflineControls() {
    $('#offline-download-start').click(function () {
        var count = parseInt($('#offline-download-count').val());
        if (!count || count < 1) {
            setDownloadProgressText('Enter how many chapters to download (1 or more).');
            return;
        }
        downloadAhead(count);
    });
    $('#offline-download-cancel').click(function () {
        offlineState.cancelDownload = true;
    });
    $('#offline-clear-downloads').click(function () {
        var store = offlineStore();
        if (!store) {
            return;
        }
        if (!window.confirm('Clear all downloaded chapters? Auto-saved nearby chapters are kept.')) {
            return;
        }
        store.clearDownloads()
            .then(function () {
                setDownloadProgressText('Downloads cleared.');
                updateOfflineStatus();
            })
            .catch(function (error) { console.warn('Clear downloads failed', error); });
    });
    $('#offline-autosave').change(function () {
        localStorage.setItem('offlineAutoSave', $(this).is(':checked'));
        if ($(this).is(':checked') && offlineState.chapters.length > 0) {
            maintainRollingWindow(offlineState.chapters, offlineState.seriesKey)
                .catch(function (error) { console.warn('Auto-save window failed', error); });
        }
    });
    $('#offline-use-cache').change(function () {
        localStorage.setItem('offlineUseCache', $(this).is(':checked'));
        syncUseCacheSetting();
    });
}

function formatOfflineBytes(bytes) {
    if (!bytes) {
        return '0 KB';
    }
    if (bytes < 1024 * 1024) {
        return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    }
    return '~' + (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function updateOfflineStatus() {
    var statusElement = $('#offline-status');
    if (!statusElement.length) {
        return;
    }
    var store = offlineStore();
    if (!store) {
        statusElement.text('Offline downloads are not supported in this browser.');
        return;
    }
    store.countAndSize()
        .then(function (summary) {
            var text = summary.downloadedCount > 0
                ? summary.downloadedCount + ' chapters downloaded • ' + formatOfflineBytes(summary.downloadedBytes)
                : 'No chapters downloaded yet.';
            if (summary.autoCount > 0) {
                text += ' • ' + summary.autoCount + ' auto-saved nearby';
            }
            statusElement.text(text);
        })
        .catch(function () {
            statusElement.text('Could not check downloaded chapters.');
        });
}

function showOfflineBadge(text) {
    $('#offline-badge-text').text(text);
    $('#offline-badge').show();
}

function fetchChaptersFromApi(url, count) {
    var apiUrl = '/read-novel/api/chapters?url=' + encodeURIComponent(url) + '&count=' + count;
    return fetch(apiUrl, { credentials: 'same-origin' }).then(function (response) {
        if (!response.ok) {
            var error = new Error('Chapter fetch failed with status ' + response.status);
            error.status = response.status;
            throw error;
        }
        return response.json();
    });
}

/**
 * Auto-save rolling window: 1 chapter before, the current page's chapters,
 * and 2 additional chapters. Auto-saved chapters outside the window (for
 * this series) are pruned; explicit downloads are never touched.
 */
async function maintainRollingWindow(currentChapters, seriesKey) {
    var store = offlineStore();
    if (!store || !currentChapters || currentChapters.length === 0) {
        return;
    }

    await store.saveChapters(currentChapters, 'auto', seriesKey);
    var currentUrls = currentChapters.map(function (chapter) { return chapter.url; });
    var firstChapter = currentChapters[0];
    var lastChapter = currentChapters[currentChapters.length - 1];

    // One chapter before: prefer the chapter we came from (already saved),
    // otherwise best-effort fetch via the previous-page link.
    var prevUrl = null;
    var storedPrev = await store.findPrevChapter(firstChapter.url, seriesKey);
    if (storedPrev) {
        prevUrl = storedPrev.url;
    } else if (firstChapter.prevPageLink) {
        var cachedPrev = await store.getChapter(firstChapter.prevPageLink);
        if (cachedPrev) {
            prevUrl = cachedPrev.url;
        } else if (navigator.onLine) {
            try {
                var prevResult = await fetchChaptersFromApi(firstChapter.prevPageLink, 1);
                if (prevResult.chapters.length > 0) {
                    await store.saveChapters(prevResult.chapters, 'auto', seriesKey);
                    prevUrl = prevResult.chapters[0].url;
                }
            } catch (error) {
                // Best-effort only; window is current/+2 without it.
            }
        }
    }

    // Two additional chapters beyond the current page.
    var nextUrls = [];
    var cursor = lastChapter.nextPageLink;
    while (cursor && nextUrls.length < 2) {
        var cachedNext = await store.getChapter(cursor);
        if (cachedNext) {
            nextUrls.push(cachedNext.url);
            cursor = cachedNext.nextPageLink;
            continue;
        }
        if (!navigator.onLine) {
            break;
        }
        try {
            var nextResult = await fetchChaptersFromApi(cursor, 2 - nextUrls.length);
            if (nextResult.chapters.length === 0) {
                break;
            }
            await store.saveChapters(nextResult.chapters, 'auto', seriesKey);
            nextResult.chapters.forEach(function (chapter) { nextUrls.push(chapter.url); });
            cursor = nextResult.nextPageLink;
        } catch (error) {
            break;
        }
    }

    // Prune only while online, so an offline session never shrinks the
    // window it may still need.
    if (navigator.onLine) {
        var keepUrls = store._pure.computeWindowKeepUrls(prevUrl, currentUrls, nextUrls);
        await store.pruneAutoWindow(seriesKey, keepUrls);
    }
    updateOfflineStatus();
}

function setDownloadProgressText(text) {
    $('#offline-download-progress-row').show();
    $('#offline-download-progress').text(text);
}

function delay(milliseconds) {
    return new Promise(function (resolve) { setTimeout(resolve, milliseconds); });
}

/**
 * Explicit download-ahead from the current position. Already-cached
 * chapters are upgraded to 'downloaded' and counted while advancing along
 * the nextPageLink chain, so re-tapping after a cancel/failure resumes.
 */
async function downloadAhead(totalToDownload) {
    var store = offlineStore();
    if (!store || offlineState.downloading || totalToDownload <= 0) {
        return;
    }
    if (!navigator.onLine) {
        setDownloadProgressText('You are offline — connect to download chapters.');
        return;
    }

    var cursor = offlineState.nextPageLink || offlineState.currentUrl;
    if (!cursor) {
        setDownloadProgressText('Open a chapter first, then download ahead from there.');
        return;
    }

    offlineState.downloading = true;
    offlineState.cancelDownload = false;
    $('#offline-download-start, #offline-download-count').prop('disabled', true);
    $('#offline-download-cancel').show();
    $('#offline-download-progress-row').show();

    var downloaded = 0;
    var seenUrls = {};
    try {
        while (downloaded < totalToDownload && cursor && !offlineState.cancelDownload) {
            if (seenUrls[cursor]) {
                break;
            }
            seenUrls[cursor] = true;

            var cachedChain = await store.getChain(cursor, totalToDownload - downloaded);
            if (cachedChain.length > 0) {
                await store.saveChapters(cachedChain, 'downloaded', offlineState.seriesKey);
                downloaded += cachedChain.length;
                cursor = cachedChain[cachedChain.length - 1].nextPageLink;
                updateDownloadProgress(downloaded, totalToDownload);
                continue;
            }

            var batchSize = Math.min(5, totalToDownload - downloaded);
            var result = await fetchChaptersFromApi(cursor, batchSize);
            if (!result.chapters || result.chapters.length === 0) {
                break;
            }
            await store.saveChapters(result.chapters, 'downloaded', offlineState.seriesKey);
            downloaded += result.chapters.length;
            cursor = result.nextPageLink;
            updateDownloadProgress(downloaded, totalToDownload);

            if (downloaded < totalToDownload && cursor && !offlineState.cancelDownload) {
                // Be polite to the source site between batches.
                await delay(300);
            }
        }

        if (offlineState.cancelDownload) {
            setDownloadProgressText('Download cancelled — ' + downloaded + ' chapters downloaded. Tap again to resume.');
        } else if (!cursor && downloaded < totalToDownload) {
            setDownloadProgressText('Done — reached the latest chapter (' + downloaded + ' chapters downloaded).');
        } else {
            setDownloadProgressText('Done — ' + downloaded + ' chapters downloaded for offline reading.');
        }
    } catch (error) {
        console.warn('Download ahead failed', error);
        if (error && error.status === 401) {
            setDownloadProgressText('Login expired — sign in again, then tap Download to resume.');
        } else {
            setDownloadProgressText('Download stopped — ' + downloaded + ' chapters downloaded. Tap again to resume.');
        }
    } finally {
        offlineState.downloading = false;
        $('#offline-download-start, #offline-download-count').prop('disabled', false);
        $('#offline-download-cancel').hide();
        updateOfflineStatus();
    }
}

function updateDownloadProgress(downloaded, totalToDownload) {
    $('#offline-download-progress').text('Downloading… ' + downloaded + '/' + totalToDownload);
    var percent = totalToDownload > 0 ? Math.round((downloaded / totalToDownload) * 100) : 0;
    $('#offline-download-progress-bar').css('width', percent + '%');
}

/* #region  Rendering chapters from IndexedDB */

function renderChaptersFromCache(startUrl, count) {
    var store = offlineStore();
    if (!store) {
        return Promise.resolve(false);
    }
    return store.getChain(startUrl, count)
        .then(function (chapters) {
            if (!chapters || chapters.length === 0) {
                return false;
            }
            offlineState.chapters = chapters;
            offlineState.nextPageLink = chapters[chapters.length - 1].nextPageLink || '';
            renderChapters(chapters, offlineState.nextPageLink);
            return true;
        })
        .catch(function () { return false; });
}

// Builds the same DOM structure/classes/paragraph ids as the server-rendered
// page so autoscroll, TTS, and the controls bar keep working offline.
function renderChapters(chapters, nextPageLink) {
    var container = document.getElementById('chapters-container');
    if (!container) {
        return;
    }
    container.innerHTML = '';
    var globalParagraphIndex = 0;

    chapters.forEach(function (chapter, chapterIndex) {
        if (chapterIndex > 0) {
            var divider = document.createElement('div');
            divider.className = 'divider chapter-divider';
            container.appendChild(divider);
        }

        var title = document.createElement('h3');
        title.className = 'chapter-title';
        title.textContent = chapter.title || '';
        container.appendChild(title);

        if (chapter.alternativeTitles) {
            var alternativeTitles = document.createElement('h6');
            alternativeTitles.textContent = 'Alternative titles: ' + chapter.alternativeTitles;
            container.appendChild(alternativeTitles);
        }

        var textContainer = document.createElement('div');
        textContainer.className = 'flow-text tap-to-scroll';
        (chapter.paragraphs || []).forEach(function (paragraphText) {
            var paragraph = document.createElement('p');
            paragraph.id = 'text-paragraph-' + globalParagraphIndex;
            globalParagraphIndex += 1;
            paragraph.textContent = paragraphText;
            textContainer.appendChild(paragraph);
        });
        textContainer.addEventListener('click', function () {
            stopAutoscroll();
            pageDown();
        });
        container.appendChild(textContainer);
    });

    if (chapters.length > 0 && chapters[0].title) {
        document.title = chapters[0].title + ' - Aung Moe';
    }
    $('#url').val(offlineState.currentUrl);
    if (window.M && M.updateTextFields) {
        M.updateTextFields();
    }

    $('#next-page-url').val(nextPageLink || '');
    var nextButton = document.getElementById('next-page-button');
    if (nextButton) {
        if (nextPageLink) {
            nextButton.style.display = '';
            nextButton.onclick = function () { nextPageClicked(nextPageLink); };
        } else {
            nextButton.style.display = 'none';
        }
    }
    $('#end-of-page').show();

    global.currentParagraph = 0;
    autoscrollIfEnabled();
    updateStateOfControlsBarPlayPauseButton();
}

function showChapterNotAvailable(fetchFailed) {
    var container = document.getElementById('chapters-container');
    if (!container) {
        return;
    }
    container.innerHTML = '';

    var heading = document.createElement('h2');
    heading.textContent = 'Uh oh...';
    container.appendChild(heading);

    var message = document.createElement('p');
    message.textContent = fetchFailed
        ? 'Could not grab the contents of the URL, and no downloaded copy of this chapter exists in this browser. Please check that the URL path is correct, or that the content is formatted nicely enough to extract.'
        : 'You appear to be offline, and this chapter has not been downloaded in this browser. Download chapters ahead of time from the reader settings while you are online.';
    container.appendChild(message);

    var backButton = document.createElement('button');
    backButton.className = 'btn waves-effect waves-light';
    backButton.textContent = 'Back';
    backButton.onclick = function () { history.back(); };
    container.appendChild(backButton);

    $('#next-page-button').hide();
    $('#end-of-page').hide();
    $('#nextpage-preloader').hide();
}
/* #endregion */

/* #endregion */
