// NavHistoryService.js
// Shared NAV fetchers for https://api.mfapi.in/mf/{fundId}
//   fetchApi(fundId)       -> full NAV history  (Portfolio Performance, Fund Detail)
//   fetchLatestApi(fundId) -> latest NAV only   (Dashboard)
//
// Responses are cached in localStorage until 6:00 AM of each day (expires daily,
// not a rolling TTL). `fetchLatestApi` additionally remembers the previous day's
// latest NAV locally so the dashboard's "Today / 1d" change keeps working without
// downloading the full history.

var MF_API_BASE_URL = "https://api.mfapi.in/mf/";
var MF_API_LATEST_SUFFIX = "/latest";

function getNext6am() {
    var now = new Date();
    var next6am = new Date(now);
    next6am.setHours(6, 0, 0, 0);
    if (next6am.getTime() <= now.getTime()) {
        next6am.setDate(next6am.getDate() + 1);
    }
    return next6am.getTime();
}

function readNavCache(cacheKey) {
    var cached = localStorage.getItem(cacheKey);
    if (!cached) {
        return null;
    }
    try {
        cached = JSON.parse(cached);
    } catch (e) {
        localStorage.removeItem(cacheKey);
        return null;
    }
    if (cached && cached.expiresAt > Date.now()) {
        return cached;
    }
    localStorage.removeItem(cacheKey);
    return null;
}

function writeNavCache(cacheKey, content) {
    try {
        localStorage.setItem(cacheKey, JSON.stringify({
            savedAt: new Date().toISOString(),
            expiresAt: getNext6am(),
            content: content
        }));
    } catch (e) {
        // Quota exceeded / private mode: still use the fresh response for this
        // session instead of failing the whole screen.
        console.warn('Unable to cache NAV response for ' + cacheKey + ' : ' + e);
    }
}

function httpGetText(url) {
    return new Promise(function (resolve, reject) {
        var request = new XMLHttpRequest();
        request.open("GET", url);

        request.onreadystatechange = function() {
            if (this.readyState === 4) {
                if (this.status === 200) {
                    resolve(this.responseText);
                } else {
                    reject('HTTP ' + this.status + ': ' + this.statusText);
                }
            }
        };

        request.onerror = function() {
            reject('Network error');
        };

        request.ontimeout = function() {
            reject('Timeout');
        };

        request.timeout = 15000;

        request.send();
    });
}

// Full NAV history: https://api.mfapi.in/mf/{fundId}
function fetchApi(fundId) {
    return new Promise(function (resolve, reject) {
        try {
            var cacheKey = 'nav_hist_' + fundId;
            var cachedApi = readNavCache(cacheKey);

            if (cachedApi) {
                resolve(cachedApi.content);
                return;
            }

            httpGetText(MF_API_BASE_URL + fundId)
                .then(function (responseText) {
                    writeNavCache(cacheKey, responseText);
                    resolve(responseText);
                })
                .catch(reject);
        } catch (e) {
            console.error(e);
            reject('Error in API Call');
        }
    });
}

// --- Latest NAV + remembered previous NAV -------------------------------

var NAV_SNAPSHOT_PREFIX = 'nav_snapshot_';

function readNavSnapshot(fundId) {
    try {
        var raw = localStorage.getItem(NAV_SNAPSHOT_PREFIX + fundId);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function writeNavSnapshot(fundId, snapshot) {
    try {
        localStorage.setItem(NAV_SNAPSHOT_PREFIX + fundId, JSON.stringify(snapshot));
    } catch (e) {
        console.warn('Unable to remember NAV snapshot for ' + fundId + ' : ' + e);
    }
}

// On a fresh install there is no snapshot yet. If a full-history response is
// already cached (e.g. the user visited Portfolio Performance first), use its
// second data point as yesterday's NAV instead of showing a 0 change.
function previousNavFromHistoryCache(fundId, latestDate) {
    var cached = readNavCache('nav_hist_' + fundId);
    if (!cached) {
        return null;
    }
    try {
        var body = JSON.parse(cached.content);
        if (!body || !body.data || !body.data.length) {
            return null;
        }
        for (var i = 0; i < body.data.length; i++) {
            if (body.data[i].date !== latestDate) {
                return { date: body.data[i].date, nav: body.data[i].nav };
            }
        }
    } catch (e) {
        return null;
    }
    return null;
}

function rememberLatestNav(fundId, latest) {
    if (!latest || !latest.date || latest.nav == null) {
        return null;
    }

    var snapshot = readNavSnapshot(fundId) || {};

    if (!snapshot.latest) {
        snapshot.latest = { date: latest.date, nav: latest.nav };
        snapshot.previous = previousNavFromHistoryCache(fundId, latest.date);
    } else if (snapshot.latest.date === latest.date) {
        // Same NAV date: correct the value, keep the remembered previous day.
        snapshot.latest.nav = latest.nav;
    } else {
        snapshot.previous = snapshot.latest;
        snapshot.latest = { date: latest.date, nav: latest.nav };
    }

    writeNavSnapshot(fundId, snapshot);
    return snapshot;
}

// Latest NAV only: https://api.mfapi.in/mf/{fundId}/latest
// The response is normalised to the same shape as the full-history API, with
// the remembered previous day appended as a second data point when available.
// This lets the dashboard reuse the existing calculateFund() logic unchanged.
function fetchLatestApi(fundId) {
    return new Promise(function (resolve, reject) {
        try {
            var cacheKey = 'nav_latest_' + fundId;
            var cachedApi = readNavCache(cacheKey);

            if (cachedApi) {
                resolve(cachedApi.content);
                return;
            }

            httpGetText(MF_API_BASE_URL + fundId + MF_API_LATEST_SUFFIX)
                .then(function (responseText) {
                    var body;
                    try {
                        body = JSON.parse(responseText);
                    } catch (e) {
                        reject('Invalid JSON from latest NAV API');
                        return;
                    }

                    if (body && body.data && body.data.length > 0) {
                        var latest = body.data[0];
                        var snapshot = rememberLatestNav(fundId, latest);
                        if (snapshot && snapshot.previous &&
                                snapshot.previous.date !== latest.date) {
                            body.data = [latest, snapshot.previous];
                        }
                    }

                    var content = JSON.stringify(body);
                    writeNavCache(cacheKey, content);
                    resolve(content);
                })
                .catch(reject);
        } catch (e) {
            console.error(e);
            reject('Error in API Call');
        }
    });
}
