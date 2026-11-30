/* =========================================================
   GOAL$GAMBIT shared API helper
   Include on any page that talks to the backend:
   <script src="../js/api.js"></script>
========================================================= */
(function () {
    "use strict";

    // Use port 5000 for file previews and common local frontend servers.
    // A custom local backend port (for example :5001) remains same-origin.
    var host = location.hostname;
    var isLocal = host === "localhost" || host === "127.0.0.1";
    var frontendPorts = ["3000", "5173", "5500", "8080"];
    var needsDefaultBackend = location.protocol === "file:" ||
        (isLocal && (!location.port || frontendPorts.indexOf(location.port) !== -1));
    var githubPagesBackend = host === "billgatesbrighton.github.io"
        ? "https://desktop-elb0fth.taildd904a.ts.net"
        : "";
    var API_BASE = window.GG_API_BASE ||
        (needsDefaultBackend ? "http://localhost:5000" : githubPagesBackend);
    var TOKEN_KEY = "goalGambitToken";
    var POST_LOGIN_PATH_KEY = "goalGambitPostLoginPath";
    var PROTECTED_PAGE_PATHS_KEY = "goalGambitProtectedPagePaths";
    // Resolve the frontend root from this shared script so the worker stays
    // inside /frontend on GitHub Pages and works from the backend's static root.
    var apiScriptUrl = document.currentScript && document.currentScript.src
        ? new URL(document.currentScript.src, location.href)
        : new URL("js/api.js", location.href);
    var frontendRootUrl = new URL("../", apiScriptUrl);
    var presenceSocket = null;
    var presenceScriptPending = false;
    var websitePresenceTimer = null;
    var presenceLifecycleInstalled = false;
    var applicationActivityPending = false;
    var onlineUserIds = new Set();
    var companionNoticeCheckInFlight = false;
    var companionNoticeRefreshPending = false;
    var companionNoticeLastCheckedAt = 0;
    var logoutInProgress = false;
    var LOGOUT_TIMEOUT_MS = 8000;

    function getToken() {
        return localStorage.getItem(TOKEN_KEY);
    }

    function rememberProtectedPage() {
        try {
            var pages = JSON.parse(sessionStorage.getItem(PROTECTED_PAGE_PATHS_KEY) || "[]");
            if (!Array.isArray(pages)) pages = [];
            if (pages.indexOf(location.pathname) === -1) pages.push(location.pathname);
            if (pages.length > 100) pages = pages.slice(-100);
            sessionStorage.setItem(PROTECTED_PAGE_PATHS_KEY, JSON.stringify(pages));
        } catch (_) {}
    }

    function isRememberedProtectedPage(pathname) {
        try {
            var pages = JSON.parse(sessionStorage.getItem(PROTECTED_PAGE_PATHS_KEY) || "[]");
            return Array.isArray(pages) && pages.indexOf(pathname) !== -1;
        } catch (_) {
            return false;
        }
    }

    function returnToHomeIfLoggedOut(event) {
        if (!event || !event.persisted || getToken()) return;
        if (isRememberedProtectedPage(location.pathname)) {
            location.replace(new URL("pages/index.html", frontendRootUrl).href);
        }
    }

    function isBackNavigation() {
        try {
            var entries = performance.getEntriesByType("navigation");
            return !!(entries.length && entries[0].type === "back_forward");
        } catch (_) {
            return false;
        }
    }

    window.addEventListener("pageshow", returnToHomeIfLoggedOut);

    function rememberMatchRoomReturn() {
        if (!/\/pages\/match-room\.html$/i.test(location.pathname)) return;
        var params = new URLSearchParams(location.search || "");
        var matchId = params.get("matchId") || "";
        if (!/^[1-9][0-9]*$/.test(matchId)) return;
        var destination = "match-room.html?matchId=" + encodeURIComponent(matchId);
        if (params.get("action") === "send-code") destination += "&action=send-code";
        try { sessionStorage.setItem(POST_LOGIN_PATH_KEY, destination); } catch (_) {}
    }

    function takePostLoginDestination() {
        var destination = "";
        try {
            destination = sessionStorage.getItem(POST_LOGIN_PATH_KEY) || "";
            sessionStorage.removeItem(POST_LOGIN_PATH_KEY);
        } catch (_) {}
        return /^match-room\.html\?matchId=[1-9][0-9]*(?:&action=send-code)?$/.test(destination)
            ? destination
            : "";
    }

    function publishPresence(ids) {
        onlineUserIds = new Set((Array.isArray(ids) ? ids : []).map(function(id) {
            return String(Number(id));
        }).filter(function(id) { return id !== "NaN" && id !== "0"; }));
        window.dispatchEvent(new CustomEvent("gg:presence-update", {
            detail: { onlineUserIds: Array.from(onlineUserIds) }
        }));
    }

    function disconnectPresence() {
        if (websitePresenceTimer) {
            window.clearInterval(websitePresenceTimer);
            websitePresenceTimer = null;
        }
        if (presenceSocket) {
            var socket = presenceSocket;
            presenceSocket = null;
            socket.disconnect();
        }
        publishPresence([]);
    }

    function emitWebsitePresence() {
        if (!presenceSocket || !presenceSocket.connected) return;
        presenceSocket.emit("website:presence", {
            // Only the Chess page renders scheduled Chess game details. A
            // visible homepage or unrelated page must not suppress reminders.
            active: /\/pages\/chess\.html$/i.test(location.pathname) &&
                document.visibilityState !== "hidden",
            activity: document.visibilityState !== "hidden" && applicationActivityPending
        });
        applicationActivityPending = false;
    }

    function markApplicationActivity() {
        if (!getToken() || document.visibilityState === "hidden") return;
        applicationActivityPending = true;
        emitWebsitePresence();
    }

    function startPresence() {
        if (!getToken()) return;
        if (presenceSocket && (presenceSocket.connected || presenceSocket.active)) return;

        function connect() {
            if (!window.io || !getToken() || presenceSocket) return;
            var socket = window.io(API_BASE || location.origin, {
                auth: { token: getToken(), clientType: "website" },
                transports: ["websocket", "polling"]
            });
            presenceSocket = socket;
            socket.on("connect", function() {
                emitWebsitePresence();
                if (!websitePresenceTimer) {
                    websitePresenceTimer = window.setInterval(emitWebsitePresence, 25000);
                }
            });
            socket.on("presence:update", function(data) {
                publishPresence(data && data.onlineUserIds);
            });
            socket.on("efootball:match-update", function(data) {
                window.dispatchEvent(new CustomEvent("gg:match-update", { detail: data || {} }));
            });
            socket.on("efootball:notification", function(data) {
                window.dispatchEvent(new CustomEvent("gg:notification-update", { detail: data || {} }));
            });
            socket.on("disconnect", function(reason) {
                if (websitePresenceTimer) {
                    window.clearInterval(websitePresenceTimer);
                    websitePresenceTimer = null;
                }
                publishPresence([]);
                if (reason === "io server disconnect" && presenceSocket === socket) {
                    presenceSocket = null;
                }
            });
        }

        if (!presenceLifecycleInstalled) {
            presenceLifecycleInstalled = true;
            document.addEventListener("visibilitychange", emitWebsitePresence);
            window.addEventListener("focus", emitWebsitePresence);
            window.addEventListener("blur", emitWebsitePresence);
            ["pointerdown", "keydown", "touchstart", "wheel"].forEach(function(eventName) {
                document.addEventListener(eventName, markApplicationActivity, { passive: true, capture: true });
            });
        }

        // A visible, authenticated page load is a real user session signal;
        // later heartbeats never extend activity unless input actually occurs.
        if (document.visibilityState !== "hidden") applicationActivityPending = true;

        if (window.io) {
            connect();
            return;
        }
        if (presenceScriptPending) return;
        presenceScriptPending = true;
        var script = document.createElement("script");
        script.src = (API_BASE || location.origin).replace(/\/+$/, "") + "/socket.io/socket.io.js";
        script.async = true;
        script.onload = function() {
            presenceScriptPending = false;
            connect();
        };
        script.onerror = function() {
            presenceScriptPending = false;
            script.remove();
        };
        document.head.appendChild(script);
    }

    function saveSession(token, user, game) {
        game = user.game || game || "";
        localStorage.setItem(TOKEN_KEY, token);
        if (user.rating != null) localStorage.setItem("goalGambitRating", String(user.rating));
        localStorage.setItem("goalGambitGame", game);
        localStorage.setItem("goalGambitUsername", user.username);
        if (user.id != null) localStorage.setItem("goalGambitUserId", String(user.id));
        localStorage.setItem("goalGambitLoggedIn", "true");

        // Safe copy of the account for older pages. NO password is stored.
        var previous = {};
        try { previous = JSON.parse(localStorage.getItem("goalGambitAccount") || "{}") || {}; } catch (e) {}
        localStorage.setItem("goalGambitAccount", JSON.stringify({
            username: user.username,
            phone: user.phone || previous.phone || "",
            game: game || previous.game || ""
        }));
        disconnectPresence();
        startPresence();
    }

    function clearSession() {
        disconnectPresence();
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem("goalGambitLoggedIn");
        localStorage.removeItem("goalGambitAccount");
        localStorage.removeItem("goalGambitUsername");
        localStorage.removeItem("goalGambitUserId");
        localStorage.removeItem("goalGambitBalance");
        localStorage.removeItem("goalGambitRating");
        localStorage.removeItem("goalGambitGame");
        localStorage.removeItem("goalGambitCurrentMatch");
        localStorage.removeItem("goalGambitTransactions");
        sessionStorage.removeItem("goalGambitPushAlternativeAcknowledged");
    }

    function clearSessionIfTokenMatches(expectedToken) {
        if (getToken() !== expectedToken) return false;
        clearSession();
        return true;
    }

    function logout() {
        if (logoutInProgress) return;
        logoutInProgress = true;
        var logoutToken = getToken();
        var completed = false;
        var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        var timeout = window.setTimeout(function() { finishLogout(false); }, LOGOUT_TIMEOUT_MS);
        function finishLogout(revoked) {
            if (completed) return;
            completed = true;
            window.clearTimeout(timeout);
            if (controller) controller.abort();
            clearSessionIfTokenMatches(logoutToken);
            try { sessionStorage.removeItem(POST_LOGIN_PATH_KEY); } catch (_) {}
            location.replace(new URL("pages/index.html", frontendRootUrl).href);
        }
        (async function() {
            try {
                await disablePushNotifications({ silent: true, signal: controller && controller.signal, authToken: logoutToken });
                if (completed) return;
                if (!logoutToken) return finishLogout(false);
                var result = await api("/api/auth/logout", {
                    method: "POST",
                    body: {},
                    noRedirect: true,
                    authToken: logoutToken,
                    signal: controller && controller.signal
                });
                finishLogout(result.ok && result.data && result.data.revoked === true);
            } catch (_) {
                finishLogout(false);
            }
        })();
    }

    function showCompanionWelcomeGuide(statusData) {
        if (!document.body || !getToken() || document.getElementById("gg-companion-welcome-guide")) return;
        if (/\/pages\/(?:login|signup)\.html$/i.test(location.pathname)) return;
        var overlay = document.createElement("div");
        overlay.id = "gg-companion-welcome-guide";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.setAttribute("aria-labelledby", "gg-welcome-title");
        overlay.style.cssText = "position:fixed;inset:0;z-index:2147483001;display:flex;align-items:center;justify-content:center;padding:12px;background:rgba(0,0,0,.86);font:15px/1.55 Arial,Helvetica,sans-serif;color:#f5f1e4";
        var card = document.createElement("section");
        card.style.cssText = "box-sizing:border-box;width:min(760px,100%);max-height:calc(100dvh - 24px);overflow:auto;padding:clamp(16px,4vw,30px);border:1px solid #8b7124;border-radius:18px;background:#101112;box-shadow:0 18px 60px #000b";
        card.innerHTML = '<div style="color:#dfb82f;font-size:12px;font-weight:800;letter-spacing:.12em">GOAL$GAMBIT · COMPETE. WIN. EARN.</div>' +
            '<h1 id="gg-welcome-title" style="margin:5px 0 4px;color:#f5d45a;font-size:clamp(24px,5vw,34px)">Welcome to GOAL$GAMBIT</h1>' +
            '<p style="margin:0 0 16px;color:#d5d0c2">Review these account and wallet reminders. Acknowledging this guide does not confirm app installation, notification permission, or wallet funding.</p>' +
            '<div style="display:grid;gap:12px">' +
            '<article style="padding:14px;border:1px solid #343331;border-radius:12px;background:#171819"><h2 style="margin:0 0 6px;color:#f0cb4c;font-size:18px">Match notifications</h2><p style="margin:0">Manage match alerts and review recent delivery activity under Notification Settings.</p></article>' +
            '<article style="padding:14px;border:1px solid #343331;border-radius:12px;background:#171819"><h2 style="margin:0 0 6px;color:#f0cb4c;font-size:18px">GOAL$GAMBIT Companion</h2><p style="margin:0 0 10px">Get optional match notifications and quick room-code replies. Gameplay remains on this website.</p><a href="../downloads/goal-gambit-companion.apk" download="GOAL-GAMBIT-Companion.apk" style="display:inline-block;padding:10px 14px;border:1px solid #dfb82f;border-radius:9px;color:#f0cb4c;font-weight:800;text-decoration:none">Download Companion App</a></article>' +
            '<article style="padding:14px;border:1px solid #343331;border-radius:12px;background:#171819"><h2 style="margin:0 0 6px;color:#f0cb4c;font-size:18px">Wallet and competitions</h2><p style="margin:0 0 10px">Wait until deposits are confirmed and visible as available balance. Pending deposits and funds locked in another match are not available entry funds. Review the entry fee and prize rules, never pay an administrator personally, and only deposit what you can afford to lose.</p><a href="wallet.html" style="display:inline-block;padding:10px 14px;border:1px solid #dfb82f;border-radius:9px;color:#f0cb4c;font-weight:800;text-decoration:none">Open Wallet</a></article>' +
            '<p style="margin:0;color:#d5d0c2">Once setup is complete, follow the instructions in each match or competition and submit results honestly.</p>' +
            '<label style="display:flex;align-items:flex-start;gap:10px;padding:12px 0;color:#f5f1e4"><input id="gg-welcome-read" type="checkbox" style="width:20px;height:20px;flex:none;margin-top:2px">I have read this setup guide and understand that acknowledging it does not confirm app installation, notification permission, or wallet funding.</label>' +
            '<p id="gg-welcome-error" role="status" aria-live="polite" style="min-height:1.4em;margin:0;color:#ffaaa5"></p>' +
            '<button id="gg-welcome-continue" type="button" disabled style="width:100%;padding:13px;border:0;border-radius:10px;background:#dfb82f;color:#111;font-weight:800;opacity:.55">I’ve Read the Guide — Continue</button></div>';
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        document.body.style.overflow = "hidden";
        var checkbox = card.querySelector("#gg-welcome-read");
        var continueButton = card.querySelector("#gg-welcome-continue");
        checkbox.addEventListener("change", function() {
            continueButton.disabled = !checkbox.checked;
            continueButton.style.opacity = checkbox.checked ? "1" : ".55";
        });
        continueButton.addEventListener("click", async function() {
            if (!checkbox.checked) return;
            continueButton.disabled = true;
            continueButton.textContent = "Saving your acknowledgement…";
            var result = await api("/api/companion/acknowledge", { method: "POST", body: { version: statusData.guideVersion } });
            if (!result.ok) {
                card.querySelector("#gg-welcome-error").textContent = result.data.message || "Could not save your acknowledgement. Check your connection and try again.";
                continueButton.disabled = false;
                continueButton.textContent = "I’ve Read the Guide — Continue";
                return;
            }
            document.removeEventListener("keydown", preventGuideDismiss, true);
            document.body.style.overflow = "";
            overlay.remove();
            refreshCompanionOnboarding(true);
        });
        function preventGuideDismiss(event) {
            if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); }
            if (event.key === "Tab") {
                var focusable = Array.from(card.querySelectorAll("button:not(:disabled),a[href],input:not(:disabled)"));
                if (!focusable.length) return;
                var first = focusable[0], last = focusable[focusable.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        }
        document.addEventListener("keydown", preventGuideDismiss, true);
        card.querySelector("#gg-welcome-continue").focus();
    }

    async function showAndroidCompanionReminder() {
        if (!document.body || document.getElementById("gg-android-companion-reminder")) return;
        var result = await api("/api/push/status", { noRedirect: true });
        if (!result.ok || Number(result.data.activeAndroidDevices || 0) > 0) return;
        var banner = document.createElement("aside");
        banner.id = "gg-android-companion-reminder";
        banner.setAttribute("role", "status");
        banner.style.cssText = "box-sizing:border-box;padding:12px 16px;border:1px solid #80671e;border-radius:10px;background:#171307;color:#f5e9bd;margin:12px auto;max-width:1100px;font:14px/1.5 Arial,sans-serif";
        var message = document.createElement("span");
        message.textContent = "Get the GOAL$GAMBIT Companion app for optional match notifications and quick room-code replies. Gameplay stays on this website.";
        banner.appendChild(message);
        var download = document.createElement("a");
        download.href = "../downloads/goal-gambit-companion.apk";
        download.download = "GOAL-GAMBIT-Companion.apk";
        download.textContent = " Download Companion App";
        download.style.cssText = "display:inline-block;margin-left:8px;color:#f5d45a;font-weight:800";
        banner.appendChild(download);
        document.body.insertBefore(banner, document.body.firstChild);
    }

    function removeAndroidCompanionDownloadUi() {
        ["gg-android-companion-download", "gg-companion-update-reminder"].forEach(function(id) {
            var element = document.getElementById(id);
            if (element) element.remove();
        });
    }

    async function refreshCompanionOnboarding(force) {
        if (!document.body) return;
        var token = getToken();
        if (!token || /\/pages\/(?:login|signup)\.html$/i.test(location.pathname)) {
            removeAndroidCompanionDownloadUi();
            return;
        }
        if (companionNoticeCheckInFlight) {
            companionNoticeRefreshPending = true;
            return;
        }
        if (!force && Date.now() - companionNoticeLastCheckedAt < 2500) return;
        companionNoticeCheckInFlight = true;
        companionNoticeRefreshPending = false;
        var status = await api("/api/companion/status", { noRedirect: true });
        companionNoticeLastCheckedAt = Date.now();
        companionNoticeCheckInFlight = false;
        removeAndroidCompanionDownloadUi();
        if (getToken() === token && status.ok && status.data.needsAcknowledgement) {
            showCompanionWelcomeGuide(status.data);
        }
        if (companionNoticeRefreshPending) refreshCompanionOnboarding(true);
    }

    window.addEventListener("focus", function() { refreshCompanionOnboarding(true); });
    window.addEventListener("pageshow", function() { refreshCompanionOnboarding(true); });
    document.addEventListener("visibilitychange", function() {
        if (!document.hidden) refreshCompanionOnboarding(true);
    });

    // Sends the request with the login token. Always resolves to
    // { ok, status, data } and never throws on HTTP errors.
    async function api(path, options) {
        options = options || {};
        var headers = { "Accept": "application/json" };
        var isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
        if (options.body !== undefined && !isFormData) headers["Content-Type"] = "application/json";
        var token = Object.prototype.hasOwnProperty.call(options, "authToken")
            ? options.authToken
            : getToken();
        if (token) headers["Authorization"] = "Bearer " + token;

        try {
            var response = await fetch(API_BASE + path, {
                method: options.method || "GET",
                headers: headers,
                body: options.body === undefined ? undefined :
                    (isFormData ? options.body : JSON.stringify(options.body)),
                signal: options.signal,
                // Account history and wallet responses must never come back
                // from a browser cache after a user clears a list.
                cache: options.cache || "no-store"
            });

            var data = null;
            try { data = await response.json(); } catch (e) {}

            if (response.status === 404 && (!data || !data.message || data.message === "API endpoint not found.")) {
                data = Object.assign({}, data || {}, {
                    message: "This feature is temporarily unavailable. Please try again shortly."
                });
            }
            if ([502, 503, 504].indexOf(response.status) >= 0 && (!data || !data.message)) {
                data = Object.assign({}, data || {}, {
                    message: "This feature is temporarily unavailable. Please try again shortly."
                });
            }

            // Do not surface credential-validation details to page UI. Keep
            // ordinary login and password errors useful while hiding backend
            // token/session internals anywhere a response message is rendered.
            if (data && typeof data.message === "string" &&
                (/\b(?:jwt|bearer token|access token|refresh token|authorization header)\b|\b(?:authentication|auth)\s+(?:token|session)\b|\b(?:invalid|expired|missing|required|revoked|malformed)\b.{0,40}\b(?:token|session)\b|\b(?:token|session)\b.{0,40}\b(?:invalid|expired|missing|revoked)\b|session expired after an account change/i.test(data.message) ||
                    (response.status === 401 && /^account not found\.?$/i.test(data.message.trim())))) {
                data = Object.assign({}, data, {
                    message: "Your sign-in could not be verified. Please sign in again."
                });
            }

            if (response.status === 401 && token && !options.noRedirect) {
                clearSession();
                location.href = "login.html";
            }

            return { ok: response.ok, status: response.status, data: data || {} };
        } catch (error) {
            return {
                ok: false,
                status: 0,
                data: { message: "Connection unavailable. Please try again shortly." }
            };
        }
    }

    // Call at the top of any page that needs a logged-in user.
    function requireLogin() {
        if (!getToken()) {
            if (isRememberedProtectedPage(location.pathname) && isBackNavigation()) {
                location.replace(new URL("pages/index.html", frontendRootUrl).href);
                return false;
            }
            rememberMatchRoomReturn();
            location.href = "login.html";
            return false;
        }
        rememberProtectedPage();
        startPresence();
        return true;
    }


    // ------------------------------------------------------------------
    // Web Push setup shared by the account, match and notification pages.
    // Permission is requested only from the explicit Enable button.
    // ------------------------------------------------------------------
    function pushBrowserSupported() {
        return !!(window.isSecureContext && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window);
    }

    function konamiNotificationsRequired() {
        var game = String(localStorage.getItem("goalGambitGame") || "").toLowerCase();
        if (!game) {
            try {
                var account = JSON.parse(localStorage.getItem("goalGambitAccount") || "{}");
                game = String(account.game || "").toLowerCase();
            } catch (_) {}
        }
        return game === "konami" || game === "both";
    }

    async function requestPushPermission() {
        throw new Error("Browser notifications are turned off. Download the GOAL$GAMBIT Android app for match alerts.");
    }

    function pushServiceWorkerUrl() {
        return new URL("sw.js", frontendRootUrl);
    }

    async function registerPushServiceWorker() {
        if (!pushBrowserSupported()) throw new Error("This browser does not support secure Web Push notifications.");
        var workerUrl = pushServiceWorkerUrl();
        var scopeUrl = frontendRootUrl;
        var registration = await navigator.serviceWorker.register(workerUrl.href, { scope: scopeUrl.pathname });
        await navigator.serviceWorker.ready;
        return registration;
    }

    function decodeApplicationServerKey(value) {
        var base64 = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
        while (base64.length % 4) base64 += "=";
        var raw = atob(base64);
        var bytes = new Uint8Array(raw.length);
        for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return bytes;
    }

    async function getPushPublicConfig() {
        var result = await api("/api/push/vapid-public-key", { noRedirect: true });
        if (!result.ok || !result.data.configured || !result.data.publicKey) {
            throw new Error(result.data && result.data.message || "Match alerts are temporarily unavailable.");
        }
        return result.data;
    }

    async function syncPushSubscription() {
        if (!pushBrowserSupported() || Notification.permission !== "granted" || !getToken()) {
            return { enabled: false, registered: false, message: "Notifications are not enabled in this browser." };
        }
        var config = await getPushPublicConfig();
        var registration = await registerPushServiceWorker();
        var subscription = await registration.pushManager.getSubscription();
        if (!subscription) {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: decodeApplicationServerKey(config.publicKey)
            });
        }
        var saved = await api("/api/push/subscriptions", {
            method: "POST",
            body: { subscription: subscription.toJSON() },
            noRedirect: true
        });
        if (!saved.ok || !saved.data.registered) {
            throw new Error(saved.data.message || "The browser subscription was not saved to your account.");
        }
        var status = await api("/api/push/status", { noRedirect: true });
        if (!status.ok || !status.data.configured || Number(status.data.activeSubscriptions) < 1) {
            throw new Error(status.data.message || "Your notification settings could not be checked right now.");
        }
        return { enabled: true, registered: true, activeSubscriptions: Number(status.data.activeSubscriptions), message: "This device is registered for match notifications." };
    }

    async function enablePushNotifications() {
        throw new Error("Browser notifications are turned off. Download the GOAL$GAMBIT Android app for match alerts.");
    }

    async function disablePushNotifications(options) {
        options = options || {};
        var authToken = Object.prototype.hasOwnProperty.call(options, "authToken")
            ? options.authToken
            : getToken();
        if (!authToken) return { disabled: false };
        try {
            var registration = null;
            if ("serviceWorker" in navigator) {
                var workerUrl = pushServiceWorkerUrl();
                registration = await navigator.serviceWorker.getRegistration(workerUrl.href);
            }
            var subscription = registration ? await registration.pushManager.getSubscription() : null;
            if (!subscription && !options.allDevices) return { disabled: false, message: "There is no push subscription on this device." };
            var response = await api("/api/push/subscriptions", {
                method: "DELETE",
                body: subscription ? { endpoint: subscription.endpoint } : {},
                noRedirect: true,
                authToken: authToken,
                signal: options.signal
            });
            if (!response.ok) throw new Error(response.data.message || "Could not turn off alerts right now.");
            if (subscription) await subscription.unsubscribe();
            return { disabled: true };
        } catch (error) {
            if (!options.silent) throw error;
            return { disabled: false, message: error.message };
        }
    }

    async function getPushStatus() {
        var browserSupported = pushBrowserSupported();
        var permission = !browserSupported ? "unsupported" : Notification.permission;
        var server = getToken() ? await api("/api/push/status", { noRedirect: true }) : { ok: false, data: {} };
        return {
            browserSupported: browserSupported,
            browserPushDisabled: true,
            permission: permission,
            configured: false,
            activeSubscriptions: server.ok ? Number(server.data.activeSubscriptions || 0) : 0,
            androidConfigured: !!(server.ok && server.data.androidConfigured),
            activeAndroidDevices: server.ok ? Number(server.data.activeAndroidDevices || 0) : 0,
            canViewAndroidDeviceDetails: !!(server.ok && server.data.canViewAndroidDeviceDetails),
            androidDevices: server.ok && server.data.canViewAndroidDeviceDetails && Array.isArray(server.data.androidDevices) ? server.data.androidDevices : [],
            thisDeviceRegistered: false,
            serverReachable: !!server.ok
        };
    }

    // ------------------------------------------------------------------
    // Wallet / profile helpers shared by every dashboard and match page
    // ------------------------------------------------------------------
    function formatMoney(amount) {
        return "KSh " + Number(amount || 0).toLocaleString("en-KE", {
            minimumFractionDigits: 2, maximumFractionDigits: 2
        });
    }

    // Reads the real wallet balance from the server and caches it.
    async function refreshBalance() {
        var w = await api("/api/wallet");
        if (w.ok && w.data.wallet) {
            var b = Number(w.data.wallet.balance) || 0;
            localStorage.setItem("goalGambitBalance", b.toFixed(2));
            return b;
        }
        return null;
    }

    // True when the wallet can cover `amount`. Shows a message if not.
    async function hasBalance(amount) {
        amount = Number(amount) || 0;
        if (amount <= 0) return true;
        var balance = await refreshBalance();
        if (balance === null) {
            alert("Could not refresh your wallet balance. Please try again shortly.");
            return false;
        }
        if (balance < amount) {
            if (confirm("Insufficient balance. You need KSh " + amount + " but only have " +
                formatMoney(balance) + ".\n\nOpen your wallet to deposit?")) {
                location.href = "wallet.html";
            }
            return false;
        }
        return true;
    }

    // Used by the chess ranked / tournament pages: checks the account's
    // game and the wallet balance, then opens the board.
    async function guardedGo(url, stake, game) {
        if (!getToken()) { location.href = "login.html"; return; }
        var me = await api("/api/me");
        if (me.ok && me.data.user && game) {
            var g = me.data.user.game;
            if (g !== "both" && g !== game) {
                alert("Your account is registered for " + (g === "konami" ? "eFootball" : "Chess") + " only.");
                return;
            }
        }
        if (await hasBalance(stake)) location.href = url;
    }

    // Home page for a given game choice.
    function homeFor(user) {
        return gameHome(user && user.game);
    }

    function gameHome(game) {
        game = String(game || "").trim().toLowerCase();

        if (game === "chess") return "chess.html";
        if (game === "konami") return "konami.html";
        if (game === "both") return "both.html";

        return "dashboard.html";
    }

    // Call at the top of a dashboard. Sends players of the wrong game to
    // their own dashboard, then fills in username, rating and balance.
    //   GG.initDashboard("chess")  -> chess.html  (chess + both players)
    //   GG.initDashboard("konami") -> konami.html (konami + both players)
    //   GG.initDashboard("both")   -> both.html   (players who chose both)
    async function initDashboard(page) {
        if (!requireLogin()) return null;
        var me = await api("/api/me");
        if (!me.ok || !me.data.user) return null;
        var user = me.data.user;

        // Each dashboard is only for the matching signup choice.
        // "both" players use both.html and may also open chess.html / konami.html.
        var allowed = page === "both" ? ["both"] : [page, "both"];
        if (allowed.indexOf(user.game) === -1) {
            location.replace(gameHome(user.game));
            return null;
        }

        localStorage.setItem("goalGambitUsername", user.username);
        localStorage.setItem("goalGambitGame", user.game || "");
        localStorage.setItem("goalGambitRating", String(user.rating));
        localStorage.setItem("goalGambitUserId", String(user.id));
        try {
            var acc = JSON.parse(localStorage.getItem("goalGambitAccount") || "{}") || {};
            acc.username = user.username; acc.phone = user.phone; acc.game = user.game;
            localStorage.setItem("goalGambitAccount", JSON.stringify(acc));
        } catch (e) {}

        fillProfile(user);
        showEmailRecoveryReminder(user);
        var balance = await refreshBalance();
        if (balance !== null) fillBalance(balance);
        await showDashboardAnnouncements();
        if (user.game === "konami" || user.game === "both") {
            showAndroidCompanionReminder().catch(function() {});
        }
        return user;
    }

    function showEmailRecoveryReminder(user) {
        if (!document.body || !user || (user.email && user.email_verified_at)) return;
        if (document.getElementById("gg-email-recovery-reminder")) return;

        var reminder = document.createElement("aside");
        reminder.id = "gg-email-recovery-reminder";
        reminder.setAttribute("role", "note");
        reminder.style.cssText = "box-sizing:border-box;max-width:1120px;margin:12px auto;padding:12px 16px;border:1px solid #b88716;border-left:4px solid #f4bd20;border-radius:10px;background:#19160e;color:#f5f1e4;font:14px/1.5 system-ui,Segoe UI,sans-serif";

        var message = document.createElement("span");
        message.textContent = user.email
            ? "Verify your email address in Account settings to enable secure password recovery."
            : "Add an email address in Account settings so you can receive secure password recovery links.";
        var link = document.createElement("a");
        link.href = "account.html#email-recovery-settings";
        link.textContent = " Add or verify email";
        link.style.cssText = "display:inline-block;margin-left:6px;color:#f4bd20;font-weight:700";
        reminder.append(message, link);

        var heading = document.querySelector("main h1, .container h1, .both-wrap h1");
        var insertionPoint = heading && heading.closest(".hero") ? heading.closest(".hero") : heading;
        if (insertionPoint && insertionPoint.parentNode) {
            insertionPoint.insertAdjacentElement("afterend", reminder);
        } else {
            var main = document.querySelector("main") || document.querySelector(".container") || document.body;
            main.insertBefore(reminder, main.firstChild);
        }
    }

    function announcementDismissalState() {
        var userId = localStorage.getItem("goalGambitUserId") || "current";
        var key = "goalGambitDismissedAnnouncements:" + userId;
        var value = {};
        try { value = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch (e) {}
        return {
            key: key,
            ids: Array.from(new Set((Array.isArray(value.ids) ? value.ids : []).map(String))),
            pending: Array.from(new Set((Array.isArray(value.pending) ? value.pending : []).map(String)))
        };
    }

    function saveAnnouncementDismissalState(state) {
        try {
            localStorage.setItem(state.key, JSON.stringify({ ids: state.ids, pending: state.pending }));
        } catch (e) {}
    }

    function removePendingAnnouncementDismissal(state, id) {
        state.pending = state.pending.filter(function(value) { return value !== String(id); });
        saveAnnouncementDismissalState(state);
    }

    async function showDashboardAnnouncements() {
        var dismissalState = announcementDismissalState();
        if (dismissalState.pending.length) {
            await Promise.all(dismissalState.pending.map(async function(id) {
                var synced = await api("/api/announcements/" + encodeURIComponent(id) + "/dismiss", { method: "POST" });
                if (synced.ok || synced.status === 404) removePendingAnnouncementDismissal(dismissalState, id);
            }));
        }

        var response = await api("/api/announcements/current");
        var list = response.ok && response.data && Array.isArray(response.data.announcements)
            ? response.data.announcements : [];
        var dismissedIds = new Set(dismissalState.ids);
        list = list.filter(function(announcement) { return !dismissedIds.has(String(announcement.id)); });
        if (!list.length || !document.body) return;

        var region = document.createElement("section");
        region.setAttribute("aria-label", "Announcements from GOAL$GAMBIT");
        region.setAttribute("aria-live", "polite");
        region.style.cssText = "box-sizing:border-box;max-width:1120px;margin:12px auto;padding:0 14px;color:#fff;font:14px/1.5 system-ui,Segoe UI,sans-serif";
        list.forEach(function (announcement) {
            var card = document.createElement("article");
            card.style.cssText = "display:flex;gap:14px;align-items:flex-start;justify-content:space-between;margin:0 0 9px;padding:12px 14px;border:1px solid #b88716;border-left:4px solid #f4bd20;border-radius:10px;background:#19160e;box-shadow:0 5px 18px rgba(0,0,0,.18)";
            var copy = document.createElement("div");
            var title = document.createElement("strong");
            title.textContent = "Announcement from GOAL$GAMBIT";
            title.style.cssText = "display:block;color:#f4bd20;margin-bottom:3px";
            var message = document.createElement("div");
            message.textContent = announcement.message || "";
            message.style.whiteSpace = "pre-wrap";
            var when = document.createElement("small");
            var created = new Date(announcement.created_at);
            when.textContent = isNaN(created.getTime()) ? "" : created.toLocaleString();
            when.style.cssText = "display:block;color:#a7adb1;margin-top:5px";
            copy.append(title, message, when);
            var dismiss = document.createElement("button");
            dismiss.type = "button";
            dismiss.textContent = "Dismiss";
            dismiss.setAttribute("aria-label", "Dismiss this announcement");
            dismiss.style.cssText = "flex:none;border:1px solid #555;background:#232629;color:#fff;border-radius:8px;padding:6px 10px;cursor:pointer;font:600 12px system-ui,Segoe UI,sans-serif";
            dismiss.addEventListener("click", function () {
                var id = String(announcement.id);
                if (dismissalState.ids.indexOf(id) === -1) dismissalState.ids.push(id);
                if (dismissalState.pending.indexOf(id) === -1) dismissalState.pending.push(id);
                saveAnnouncementDismissalState(dismissalState);
                card.remove();
                if (!region.children.length) region.remove();
                api("/api/announcements/" + encodeURIComponent(id) + "/dismiss", { method: "POST" })
                    .then(function(result) {
                        if (result.ok || result.status === 404) removePendingAnnouncementDismissal(dismissalState, id);
                    });
            });
            card.append(copy, dismiss);
            region.appendChild(card);
        });
        document.body.insertBefore(region, document.body.firstChild);
    }

    function fillProfile(user) {
        document.querySelectorAll("[data-gg='username']").forEach(function (el) {
            el.textContent = user.username;
        });
        document.querySelectorAll("[data-gg='rating']").forEach(function (el) {
            el.textContent = user.rating;
        });
        document.querySelectorAll("[data-gg='phone']").forEach(function (el) {
            el.textContent = user.phone || "-";
        });
    }

    function fillBalance(balance) {
        document.querySelectorAll("[data-gg='balance']").forEach(function (el) {
            el.textContent = formatMoney(balance);
        });
    }

    window.GG = {
        API_BASE: API_BASE,
        api: api,
        getToken: getToken,
        takePostLoginDestination: takePostLoginDestination,
        saveSession: saveSession,
        clearSession: clearSession,
        logout: logout,
        requireLogin: requireLogin,
        refreshBalance: refreshBalance,
        hasBalance: hasBalance,
        guardedGo: guardedGo,
        homeFor: homeFor,
        initDashboard: initDashboard,
        fillProfile: fillProfile,
        fillBalance: fillBalance,
        formatMoney: formatMoney,
        startPresence: startPresence,
        enablePushNotifications: enablePushNotifications,
        requestPushPermission: requestPushPermission,
        supportsPushNotifications: pushBrowserSupported,
        konamiNotificationsRequired: konamiNotificationsRequired,
        disablePushNotifications: disablePushNotifications,
        getPushStatus: getPushStatus,
        syncPushSubscription: syncPushSubscription,
        isUserOnline: function(id) { return onlineUserIds.has(String(Number(id))); },
        getOnlineUserIds: function() { return Array.from(onlineUserIds); },
        escapeHTML: function (value) {
            return String(value == null ? "" : value)
                .replace(/&/g, "&amp;").replace(/</g, "&lt;")
                .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
        },
        gameHome: gameHome
    };

    // Show a short offline banner when the backend or database is unreachable.
    // The health probe is read-only, unauthenticated, and never sends payment data.
    function initServerStatus() {
        if (window.__GG_STATUS_MONITOR_STARTED || !document.body) return;
        window.__GG_STATUS_MONITOR_STARTED = true;

        var banner = document.createElement("div");
        banner.id = "gg-server-status";
        banner.hidden = true;
        banner.setAttribute("role", "status");
        banner.setAttribute("aria-live", "polite");
        banner.style.cssText = [
            "box-sizing:border-box",
            "display:none",
            "position:fixed",
            "top:0",
            "right:0",
            "bottom:0",
            "left:0",
            "z-index:2147483647",
            "width:100vw",
            "min-height:100vh",
            "min-height:100dvh",
            "padding:24px",
            "align-items:center",
            "justify-content:center",
            "text-align:center",
            "font:700 24px/1.35 Arial,Helvetica,sans-serif",
            "color:#111",
            "background:#fff",
            "border:0",
            "box-shadow:none"
        ].join(";");

        // Put the status at the top of the page so it stays visible while scrolling.
        document.body.insertBefore(banner, document.body.firstChild);

        var retryTimer = null;
        var consecutiveFailures = 0;
        var healthCheckInFlight = false;
        var healthBase = API_BASE || location.origin;
        if (!healthBase || healthBase === "null" || location.protocol === "file:") {
            healthBase = "http://localhost:5000";
        }
        healthBase = healthBase.replace(/\/+$/, "");

        function showOffline() {
            banner.textContent = "Server offline";
            banner.style.background = "#fff";
            banner.style.color = "#111";
            banner.style.border = "0";
            banner.setAttribute("role", "alert");
            banner.setAttribute("aria-live", "assertive");
            banner.hidden = false;
            banner.style.display = "flex";
        }

        function showOnline() {
            // The status page should only cover the site while the backend is
            // unavailable. Once health checks pass, return to the page at once.
            banner.hidden = true;
            banner.style.display = "none";
        }

        function scheduleHealthRetry() {
            if (retryTimer) return;
            retryTimer = window.setTimeout(function () {
                retryTimer = null;
                checkServer();
            }, 1500);
        }

        async function checkServer() {
            if (healthCheckInFlight) return;
            healthCheckInFlight = true;
            var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            var timeout = window.setTimeout(function () {
                if (controller) controller.abort();
            }, 7000);
            try {
                var response = await fetch(healthBase + "/api/health/live", {
                    method: "GET",
                    headers: { "Accept": "application/json" },
                    cache: "no-store",
                    credentials: "omit",
                    signal: controller ? controller.signal : undefined
                });
                // A 404 means a pre-liveness backend answered the request; that
                // is still evidence that the server is online during rollout.
                var health = null;
                try { health = await response.json(); } catch (_) {}
                if (response.status === 404 ||
                    (response.ok && health && health.success === true && health.server === "online")) {
                    consecutiveFailures = 0;
                    if (retryTimer) {
                        window.clearTimeout(retryTimer);
                        retryTimer = null;
                    }
                    showOnline();
                } else {
                    consecutiveFailures++;
                    if (consecutiveFailures >= 2) showOffline();
                    else scheduleHealthRetry();
                }
            } catch (error) {
                consecutiveFailures++;
                if (consecutiveFailures >= 2) showOffline();
                else scheduleHealthRetry();
            } finally {
                window.clearTimeout(timeout);
                healthCheckInFlight = false;
            }
        }

        checkServer();
        window.setInterval(checkServer, 25000);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function() { refreshCompanionOnboarding(true); }, { once: true });
    } else {
        refreshCompanionOnboarding(true);
    }
    initServerStatus();

})();
