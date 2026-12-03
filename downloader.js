// Background script: Firefox runs it as an event page, Chrome as a service worker.
// Either may be suspended between two events, so found videos are kept in
// storage.session (cleared when the browser closes), one key per video.

const api = globalThis.browser ?? globalThis.chrome;

// The UbiCast player asks for its playback URLs with a GET request such as
// https://ubicast-server.tld/api/v2/medias/modes/?oid=<oid>&html5=webm_ogg_ogv_oga_mp4_m4a_mp3_m3u8&yt=yt
// see: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Match_patterns
api.webRequest.onCompleted.addListener(
    onModesRequest,
    {urls: ['*://*/api/v2/medias/modes/*']}
);

function onModesRequest(details) {
    // Only process requests made by a page (bound to a tab): our own fetches
    // below have tabId -1, which prevents an endless loop.
    if (details.tabId === -1 || details.method !== 'GET' || details.statusCode !== 200) {
        return;
    }

    const modesURL = new URL(details.url);
    const oid = modesURL.searchParams.get('oid');

    if (!oid || !modesURL.searchParams.has('html5')) {
        return;
    }

    processMedia(modesURL, oid).catch(err => console.warn('UbiCast Downloader: failed to process', oid, err));
}

async function fetchJSON(url) {
    // credentials: send the user's session cookies, for videos that require a login
    const response = await fetch(url, {credentials: 'include'});

    if (!response.ok) {
        throw new Error('HTTP ' + response.status + ' for ' + url);
    }

    return response.json();
}

function hasModes(json) {
    return json && json.success !== false && Array.isArray(json.names) && json.names.length > 0;
}

async function processMedia(modesURL, oid) {
    // Same request without the HLS format 'm3u8': the server then answers with
    // direct URLs to the video and audio files.
    const directURL = new URL(modesURL);
    const formats = directURL.searchParams.get('html5').split('_').filter(f => f && f !== 'm3u8');
    directURL.searchParams.set('html5', formats.join('_'));

    let modes = formats.length > 0 ? await fetchJSON(directURL) : null;
    let streamOnly = false;

    if (!hasModes(modes)) {
        // This server only streams: keep the HLS playlists, the popup shows how to save them with ffmpeg.
        modes = await fetchJSON(modesURL);
        streamOnly = true;

        if (!hasModes(modes)) {
            throw new Error('no playable mode in ' + JSON.stringify(modes).slice(0, 200));
        }
    }

    // Metadata: https://ubicast-server.tld/api/v2/medias/get/?oid=<oid>
    // Not essential, the video is listed even if this request fails.
    let info = {};
    try {
        const metadataURL = new URL('../get/', modesURL);
        metadataURL.search = '?oid=' + encodeURIComponent(oid);
        info = (await fetchJSON(metadataURL)).info || {};
    } catch (err) {
        console.warn('UbiCast Downloader: no metadata for', oid, err);
    }

    const files = [];

    for (const name of modes.names) {
        const mode = modes[name];

        if (!mode) {
            continue;
        }

        if (mode.resource && mode.resource.url) {
            files.push(fileEntry(mode.label || name, mode.resource.width ? 'video' : 'audio', mode.resource));
        }

        const tracks = (mode.tracks || []).filter(track => track && track.url);
        tracks.forEach((track, i) => {
            const label = (mode.label || name) + (tracks.length > 1 ? ' ' + (i + 1) : '');
            files.push(fileEntry(label, 'audio', track));
        });
    }

    await api.storage.session.set({
        ['video:' + oid]: {
            oid: oid,
            title: info.title || oid,
            duration: modes.duration || info.duration_s || 0,
            date: info.add_date || '',
            speaker: info.speaker || '',
            license: info.license || '',
            license_url: info.license_url || '',
            website: modesURL.hostname,
            page: modesURL.origin + '/permalink/' + encodeURIComponent(oid) + '/',
            streamOnly: streamOnly,
            files: files,
            found: Date.now()
        }
    });
}

function fileEntry(label, kind, resource) {
    return {
        label: label,
        kind: kind,
        url: resource.url,
        filename: filenameOf(resource.url),
        format: resource.format || '',
        bitrate: resource.bitrate || 0,
        width: resource.width || 0,
        height: resource.height || 0
    };
}

function filenameOf(url) {
    // e.g. media_720_iQHbVjAogN.mp4, v125cff193a4d47sulfe_0.mp3, "01 2014_07_16 Trevor Wooley 2pm-3pm_low.mp4"
    try {
        return decodeURIComponent(new URL(url).pathname.split('/').pop()) || url;
    } catch (err) {
        return url;
    }
}
