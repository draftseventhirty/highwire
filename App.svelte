<script lang="ts">
    import { set_css_vars } from "gpuix-svelte";
    import { NativeRadioPlayer, type StreamMetadata } from "./src/lib/audio.ts";
    import { fetchStationLogo, toDataUrl } from "./src/lib/stationLogo.ts";

    interface Station {
        name: string;
        url: string;
    }

    const STATIONS_FILE = "./stations.json";

    let theme = $state<"light" | "dark">("dark");

    $effect(() => {
        set_css_vars(
            theme === "dark"
                ? {
                      "pico-bg": "#13171f",
                      "pico-color": "#c2c7d0",
                      "pico-primary": "#ffbf00",
                      "pico-code-background-color": "#181c25",
                      "pico-code-color": "#2a3140",
                      "pico-card-background-color": "#1c212c",
                      "pico-card-color": "#c2c7d0",
                  }
                : {
                      "pico-bg": "#ffffff",
                      "pico-color": "#373c44",
                      "pico-primary": "#b78800",
                      "pico-code-background-color": "#f3f5f7",
                      "pico-code-color": "#dfe3eb",
                      "pico-card-background-color": "#ffffff",
                      "pico-card-color": "#373c44",
                  },
        );
    });

    function toggleTheme() {
        theme = theme === "light" ? "dark" : "light";
    }

    // Persistent station storage via Bun file API (replaces localStorage)
    let stations = $state<Station[]>([]);

    async function loadStations() {
        try {
            const file = Bun.file(STATIONS_FILE);
            if (await file.exists()) {
                stations = await file.json();
            }
        } catch {
            stations = [];
        }
    }

    async function storeStationList() {
        await Bun.write(STATIONS_FILE, JSON.stringify(stations, null, 2));
    }

    loadStations();

    // Dialog & player state
    let showAddDialog = $state(false);
    let showRemoveDialog = $state(false);
    let newStation = $state("");
    let newStationName = $state("");
    let selectedStation = $state("");
    let nowPlayingTrack = $state("");
    let nowPlayingArtwork = $state("");
    let isPlaying = $state(false);
    let volume = $state(0.8);
    let mutePlayer = $state(false);

    const player = new NativeRadioPlayer();
    player.onPlay = () => (isPlaying = true);
    player.onStop = () => (isPlaying = false);

    // Artwork source priority: ICY metadata from the stream (icy-logo / icy_artwork) beats the
    // Radio Browser / homepage lookup, and either one replaces the other when it arrives.
    let icyArtworkSeen = false;
    let lookupSettled: (() => void) | null = null;

    player.onMetadata = (meta: StreamMetadata) => {
        if (meta.StreamTitle) nowPlayingTrack = meta.StreamTitle;
        // ICY artwork arrives as an http(s) URL; inline it so <img> can paint it.
        const artwork = meta.StreamUrl;
        if (artwork && /^https?:\/\//i.test(artwork)) {
            const expected = selectedStation;
            toDataUrl(artwork).then((dataUrl) => {
                if (dataUrl && selectedStation === expected) {
                    nowPlayingArtwork = dataUrl;
                    icyArtworkSeen = true;
                    lookupSettled?.();
                }
            });
        }
    };

    async function selectStation(station: Station) {
        selectedStation = station.url;
        nowPlayingTrack = station.name;
        nowPlayingArtwork = "";

        // Give the stream a short head start: if it advertises its own artwork in ICY
        // metadata, that wins and the database lookup is skipped entirely.
        icyArtworkSeen = false;
        const stream = player.play(station.url);
        const icy = new Promise<boolean>((resolve) => {
            lookupSettled = () => resolve(true);
            setTimeout(() => resolve(icyArtworkSeen), 2500);
        });
        const gotIcy = await icy.catch(() => false);
        lookupSettled = null;

        if (!gotIcy && selectedStation === station.url) {
            const logo = await fetchStationLogo(station.url, station.name);
            // An ICY logo that landed while the lookup was in flight still wins.
            if (logo && selectedStation === station.url && !icyArtworkSeen) {
                nowPlayingArtwork = logo;
            }
        }

        await stream;
    }

    async function addStation() {
        if (!newStation) return;
        stations = [
            ...stations,
            { name: newStationName || newStation, url: newStation },
        ];
        newStation = "";
        newStationName = "";
        await storeStationList();
        showAddDialog = false;
    }

    async function togglePlayPause() {
        if (!selectedStation) return;
        if (isPlaying) {
            await player.stop();
        } else {
            await player.play(selectedStation);
        }
    }

    async function removeStation() {
        const index = stations.findIndex((s) => s.url === selectedStation);
        if (index !== -1) {
            stations.splice(index, 1);
            stations = [...stations];
        }
        if (isPlaying) await player.stop();
        selectedStation = "";
        await storeStationList();
        showRemoveDialog = false;
    }

    function openRemoveDialog() {
        if (!selectedStation) return;
        showRemoveDialog = true;
    }

    function adjustVolume(delta: number) {
        volume = Math.max(0, Math.min(1, Number((volume + delta).toFixed(2))));
        player.setVolume(volume, mutePlayer);
    }

    function toggleMute() {
        mutePlayer = !mutePlayer;
        player.setVolume(volume, mutePlayer);
    }
</script>

<div class="app-root">
    <!-- Top Bar -->
    <div class="bar">
        <text class="app-title">highwire v0.1</text>
        <button class="icon-btn" onclick={toggleTheme}>
            <text class="icon-text">{theme === "light" ? "☾" : "☀"}</text>
        </button>
    </div>

    <!-- Main Area -->
    <div class="main-area">
        <!-- Station List -->
        <div class="station-list">
            {#if stations.length === 0}
                <text class="empty-hint">
                    No saved stations. Click + to add one.
                </text>
            {:else}
                {#each stations as station}
                    <div class="station-item">
                        <button
                            class={selectedStation === station.url
                                ? "station-btn-active"
                                : "station-btn"}
                            onclick={() => selectStation(station)}
                        >
                            <text class="station-btn-text">{station.name}</text>
                        </button>
                    </div>
                {/each}
            {/if}
        </div>

        <!-- Player Area -->
        <div class="player-area">
            {#if nowPlayingArtwork}
                <img class="cover-art" src={nowPlayingArtwork} />
            {:else}
                <div class="cover-placeholder">
                    <text class="cover-placeholder-text">highwire</text>
                </div>
            {/if}

            <text class="now-playing-title">
                {isPlaying
                    ? nowPlayingTrack || "Streaming..."
                    : "Nothing playing"}
            </text>
            <button class="play-pause" onclick={togglePlayPause}>
                <text class="play-pause-text">
                    {isPlaying ? "❚❚ Pause" : "▶ Play"}
                </text>
            </button>
        </div>
    </div>

    <!-- Bottom Bar -->
    <div class="bar">
        <div class="volume-controls">
            <button class="icon-btn" onclick={toggleMute}>
                <text class="icon-text">{mutePlayer ? "🔇" : "🔊"}</text>
            </button>
            <button class="vol-step" onclick={() => adjustVolume(-0.1)}>
                <text class="icon-text">-</text>
            </button>
            <div class="volume-track">
                <div
                    class="volume-fill"
                    style={`width: ${mutePlayer ? 0 : Math.round(volume * 100)}%`}
                ></div>
            </div>
            <button class="vol-step" onclick={() => adjustVolume(0.1)}>
                <text class="icon-text">+</text>
            </button>
        </div>

        <div class="bar-actions">
            <button class="icon-btn" onclick={openRemoveDialog}>
                <text class="icon-text">−</text>
            </button>
            <button class="icon-btn" onclick={() => (showAddDialog = true)}>
                <text class="icon-text">+</text>
            </button>
        </div>
    </div>

    <!-- Add Station Modal Overlay -->
    {#if showAddDialog}
        <div class="modal-backdrop">
            <div class="popup-card">
                <text class="popup-title">Add a new station</text>
                <input
                    class="text-input"
                    value={newStation}
                    onchange={(e) => (newStation = e.value)}
                    placeholder="enter a direct stream URL"
                />
                <input
                    class="text-input"
                    value={newStationName}
                    onchange={(e) => (newStationName = e.value)}
                    placeholder="enter the stream's name"
                />
                <div class="dialog-actions">
                    <button class="dialog-btn" onclick={addStation}>
                        <text class="dialog-btn-text">Add</text>
                    </button>
                    <button
                        class="dialog-btn"
                        onclick={() => (showAddDialog = false)}
                    >
                        <text class="dialog-btn-text">Cancel</text>
                    </button>
                </div>
            </div>
        </div>
    {/if}

    <!-- Remove Station Modal Overlay -->
    {#if showRemoveDialog}
        <div class="modal-backdrop">
            <div class="popup-card">
                <text class="popup-alert">!!</text>
                <text class="popup-title">
                    Are you sure you want to remove "{selectedStation}"?
                </text>
                <div class="dialog-actions">
                    <button class="dialog-btn" onclick={removeStation}>
                        <text class="dialog-btn-text">Remove</text>
                    </button>
                    <button
                        class="dialog-btn"
                        onclick={() => (showRemoveDialog = false)}
                    >
                        <text class="dialog-btn-text">Keep</text>
                    </button>
                </div>
            </div>
        </div>
    {/if}
</div>

<style>
    .app-root {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        background-color: var(--pico-bg);
    }

    .bar {
        display: flex;
        flex-direction: row;
        justify-content: space-between;
        align-items: center;
        background-color: var(--pico-code-background-color);
        height: 48px;
        flex-shrink: 0;
        padding-left: 12px;
        padding-right: 12px;
    }

    .app-title {
        font-family: "Inter";
        font-size: 18px;
        font-style: italic;
        color: var(--pico-color);
    }

    .icon-btn {
        width: 34px;
        height: 34px;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 6px;
        background-color: var(--pico-bg);
    }

    .icon-text {
        color: var(--pico-color);
        font-size: 15px;
    }

    .main-area {
        display: flex;
        flex-direction: row;
        flex-grow: 1;
        flex-basis: 0;
        min-height: 0;
        width: 100%;
    }

    .station-list {
        display: flex;
        flex-direction: column;
        width: 25%;
        height: 100%;
        overflow: scroll;
        border-width: 2px;
        border-color: var(--pico-code-color);
        border-radius: 4px;
    }

    .empty-hint {
        text-align: center;
        font-family: "Inter";
        color: var(--pico-color);
        opacity: 0.6;
        padding: 12px;
    }

    .station-item {
        padding: 10px;
        border-bottom-width: 1px;
        border-color: var(--pico-code-color);
    }

    .station-btn {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
        padding: 10px;
        border-radius: 4px;
        background-color: var(--pico-code-background-color);
    }

    .station-btn-active {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
        padding: 10px;
        border-radius: 4px;
        border-width: 2px;
        border-color: var(--pico-primary);
        background-color: var(--pico-code-background-color);
    }

    .station-btn-text {
        font-family: "Inter";
        font-size: 15px;
        color: var(--pico-card-color);
    }

    .player-area {
        display: flex;
        flex-direction: column;
        width: 75%;
        height: 100%;
        align-items: center;
        justify-content: center;
        gap: 12px;
    }

    .cover-art {
        width: 256px;
        height: 256px;
        border-radius: 8px;
    }

    .now-playing-title {
        font-family: "Inter";
        font-size: 20px;
        color: var(--pico-color);
        text-align: center;
    }

    .play-pause {
        padding-left: 24px;
        padding-right: 24px;
        height: 36px;
        border-radius: 6px;
        background-color: var(--pico-primary);
        display: flex;
        align-items: center;
        justify-content: center;
    }

    .play-pause-text {
        color: #13171f;
        font-size: 14px;
    }
    .volume-controls {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 8px;
    }
    .vol-step {
        width: 26px;
        height: 26px;
        border-radius: 4px;
        background-color: var(--pico-bg);
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .volume-track {
        width: 120px;
        height: 8px;
        border-radius: 4px;
        background-color: var(--pico-code-color);
        overflow: hidden;
    }
    .volume-fill {
        height: 100%;
        background-color: var(--pico-primary);
    }
    .bar-actions {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 8px;
    }
    .modal-backdrop {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background-color: rgba(0, 0, 0, 0.55);
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .popup-card {
        width: 380px;
        padding: 20px;
        border-radius: 8px;
        border-width: 1px;
        border-color: var(--pico-code-color);
        background-color: var(--pico-card-background-color);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
    }
    .popup-alert {
        font-size: 22px;
        color: var(--pico-primary);
    }
    .popup-title {
        font-family: "Inter";
        font-size: 15px;
        color: var(--pico-color);
        text-align: center;
    }
    .text-input {
        width: 100%;
        padding: 8px;
        border-width: 1px;
        border-color: var(--pico-code-color);
        border-radius: 4px;
        background-color: var(--pico-bg);
        color: var(--pico-color);
    }
    .dialog-actions {
        display: flex;
        flex-direction: row;
        justify-content: center;
        gap: 10px;
        margin-top: 8px;
    }
    .dialog-btn {
        padding-left: 20px;
        padding-right: 20px;
        padding-top: 8px;
        padding-bottom: 8px;
        border-radius: 6px;
        background-color: var(--pico-primary);
    }
    .dialog-btn-text {
        color: #13171f;
        font-size: 14px;
    }
    .cover-placeholder {
        width: 256px;
        height: 256px;
        border-radius: 12px;
        background-color: #000000;
        display: flex;
        align-items: center;
        justify-content: center;
    }

    .cover-placeholder-text {
        color: #ffffff;
        font-family: "Noto Sans";
        font-size: 28px;
        font-style: italic;
        font-weight: bold;
    }
</style>
