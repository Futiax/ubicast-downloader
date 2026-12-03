const api = globalThis.browser ?? globalThis.chrome;

// Build DOM nodes rather than HTML strings: titles and speakers come from the server.
function el(tag, props, ...children) {
    const node = document.createElement(tag);
    Object.assign(node, props || {});
    for (const child of children) {
        if (child !== null && child !== undefined && child !== false) {
            node.append(child);
        }
    }
    return node;
}

function secondary(...children) {
    return el('span', {className: 'text-secondary'}, ...children);
}

// Links come from the server: only keep web URLs.
function link(url, text) {
    return /^https?:\/\//i.test(url || '') ? el('a', {href: url, target: '_blank'}, text) : text;
}

function formatDuration(totalSeconds) {
    const total = Math.floor(totalSeconds || 0);
    const h = Math.floor(total / 3600);
    const m = Math.floor(total / 60) % 60;
    const s = total % 60;
    const pad = n => String(n).padStart(2, '0');
    return (h > 0 ? h + ':' : '') + pad(m) + ':' + pad(s);
}

function formatDate(value) {
    // UbiCast sends "2026-10-23 09:07:02"
    const date = new Date(String(value).replace(' ', 'T'));
    return isNaN(date) ? '' : date.toLocaleDateString();
}

function safeFilename(name) {
    return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) || 'video';
}

function extensionOf(file) {
    const match = file.filename.match(/\.([a-z0-9]{2,4})$/i);
    return match ? match[1] : (file.format || 'mp4');
}

function shellQuote(text) {
    return "'" + text.replace(/'/g, "'\\''") + "'";
}

function describe(file) {
    const kbps = Math.round(file.bitrate / 1000) + ' kb/s';
    if (file.kind === 'video') {
        return '🎥 ' + file.label + ' (' + file.width + 'x' + file.height + ', ' + kbps + ')';
    }
    return '🎧 ' + file.label + ' (' + kbps + ')';
}

function directFileRow(video, file) {
    const button = el('button', {className: 'download', title: 'Download'}, '⬇');
    button.addEventListener('click', () => {
        api.downloads.download({
            url: file.url,
            filename: safeFilename(video.title + ' - ' + file.label) + '.' + extensionOf(file),
            saveAs: false
        }).catch(err => {
            button.textContent = '⚠';
            button.title = String(err);
        });
    });

    return el('div', {className: 'file'},
        button, ' ',
        el('span', {className: 'mono'}, describe(file)), el('br'),
        link(file.url, file.filename)
    );
}

// HLS only: the video playlist often has no sound, the audio comes as a separate playlist.
function ffmpegCommand(video) {
    const videos = video.files.filter(f => f.kind === 'video').sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
    const audio = video.files.find(f => f.kind === 'audio');
    const output = shellQuote(safeFilename(video.title) + '.mp4');

    if (videos.length > 0 && audio) {
        return 'ffmpeg -i ' + shellQuote(videos[0].url) + ' -i ' + shellQuote(audio.url) +
            ' -map 0:v -map 1:a -c copy -bsf:a aac_adtstoasc ' + output;
    }
    const only = videos[0] || audio;
    if (!only) {
        return '';
    }
    return 'ffmpeg -i ' + shellQuote(only.url) + ' -c copy' +
        (only.kind === 'audio' ? ' -vn ' + shellQuote(safeFilename(video.title) + '.m4a') : ' -bsf:a aac_adtstoasc ' + output);
}

function streamOnlyBlock(video) {
    const command = ffmpegCommand(video);
    const copy = el('button', {}, 'Copy ffmpeg command');
    copy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(command);
        copy.textContent = 'Copied ✔';
    });

    return el('div', {},
        el('div', {className: 'warning'}, 'No direct file on this server, only HLS streams:'),
        ...video.files.map(file => el('div', {className: 'file'},
            el('span', {className: 'mono'}, describe(file)), el('br'),
            link(file.url, file.filename)
        )),
        command ? el('div', {}, el('code', {className: 'command'}, command), el('br'), copy) : null
    );
}

function videoBlock(video) {
    const license = video.license ? secondary('📝 ', link(video.license_url, video.license)) : null;

    return el('div', {className: 'video-container'},
        link(video.page, el('b', {}, video.title)),
        ' (', el('span', {className: 'mono'}, formatDuration(video.duration)), ')', el('br'),
        secondary('🌍 ' + video.website + ' '),
        formatDate(video.date) ? secondary('📅 ' + formatDate(video.date)) : null, el('br'),
        video.speaker ? secondary('✍🏻 ' + video.speaker + ' ') : null,
        license,
        (video.speaker || video.license) ? el('br') : null,
        el('br'),
        ...(video.streamOnly ? [streamOnlyBlock(video)] : video.files.map(file => directFileRow(video, file)))
    );
}

async function render() {
    const stored = await api.storage.session.get(null);
    const videos = Object.entries(stored)
        .filter(([key]) => key.startsWith('video:'))
        .map(([, video]) => video)
        .sort((a, b) => b.found - a.found);

    const list = document.getElementById('video-urls');
    const clear = document.getElementById('clear');

    if (videos.length === 0) {
        list.replaceChildren(el('div', {className: 'center'}, 'No videos found so far. Play a video on a UbiCast page, then open this menu again.'));
        clear.hidden = true;
    } else {
        list.replaceChildren(...videos.map(videoBlock));
        clear.hidden = false;
    }
}

document.getElementById('clear').addEventListener('click', async () => {
    const keys = Object.keys(await api.storage.session.get(null)).filter(key => key.startsWith('video:'));
    await api.storage.session.remove(keys);
    render();
});

render();
