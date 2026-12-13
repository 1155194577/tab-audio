async function decode(blob, name) {
    const data = await blob.arrayBuffer();
    if (data.byteLength >= 44) {
        const wav = new DataView(data);
        if (wav.getUint32(0) === 0x52494646 && wav.getUint32(8) === 0x57415645 &&
            wav.getUint32(12) === 0x666d7420 && wav.getUint32(16, true) === 16 &&
            wav.getUint16(20, true) === 1 && [1, 2].includes(wav.getUint16(22, true)) &&
            wav.getUint32(24, true) === 48000 && wav.getUint16(34, true) === 16 &&
            wav.getUint32(36) === 0x64617461 && wav.getUint32(40, true) === data.byteLength - 44) {
            return { name, wav: new Uint8Array(data) };
        }
    }
    const decoder = new OfflineAudioContext(1, 1, 48000);
    let audio;
    try {
        audio = await decoder.decodeAudioData(data);
    } catch {
        throw new Error("Could not decode this audio. Try a WAV or MP3 file.");
    }
    if (audio.numberOfChannels > 2) {
        throw new Error("Choose mono or stereo audio.");
    }
    return {
        name,
        rate: audio.sampleRate,
        left: audio.getChannelData(0),
        right: audio.numberOfChannels === 2 ? audio.getChannelData(1) : undefined,
    };
}

export async function importAudio() {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = "audio/*,.wav,.mp3,.m4a,.aac,.ogg,.opus,.flac,.webm";
    picker.hidden = true;
    document.body.append(picker);
    try {
        const file = await new Promise(resolve => {
            picker.addEventListener("change", () => resolve(picker.files[0]), { once: true });
            picker.addEventListener("cancel", () => resolve(null), { once: true });
            if (picker.showPicker) picker.showPicker();
            else picker.click();
        });
        if (file) {
            const { name, size, type } = file;
            window.dispatchEvent(new CustomEvent("tab-audio:source-upload", { detail: { name, size, type } }));
            return decode(file, name);
        }
        return null;
    } finally {
        picker.remove();
    }
}

export async function recordVoice() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        throw new Error("Microphone recording needs a supported browser on HTTPS or localhost.");
    }
    let context, source, analyser, samples, stream;
    function releaseMonitor() {
        source?.disconnect();
        analyser?.disconnect();
        if (context && context.state !== "closed") context.close().catch(() => {});
        context = source = analyser = samples = undefined;
    }
    function release() {
        releaseMonitor();
        stream?.getTracks().forEach(track => track.stop());
        stream = undefined;
    }
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const recorder = new MediaRecorder(stream);
        const chunks = [];
        recorder.addEventListener("dataavailable", event => {
            if (event.data.size) chunks.push(event.data);
        });
        recorder.start();
        const started = performance.now();
        try {
            context = new AudioContext();
            source = context.createMediaStreamSource(stream);
            analyser = context.createAnalyser();
            samples = new Float32Array(analyser.fftSize);
            source.connect(analyser);
            context.resume().catch(() => {});
        } catch {
            releaseMonitor();
        }
        const result = new Promise((resolve, reject) => {
            recorder.addEventListener("stop", () => {
                release();
                resolve(new Blob(chunks, { type: recorder.mimeType }));
            }, { once: true });
            recorder.addEventListener("error", event => {
                release();
                reject(event.error);
            }, { once: true });
        });
        result.catch(() => {});
        return {
            get ended() {
                return !stream || recorder.state === "inactive";
            },
            feedback() {
                if (this.ended) return null;
                let level = 0;
                if (context?.state === "running") {
                    analyser.getFloatTimeDomainData(samples);
                    let power = 0;
                    for (const sample of samples) power += sample * sample;
                    level = Math.min(1, Math.sqrt(power / samples.length) * 4);
                }
                return { elapsed: performance.now() - started, level };
            },
            cancel() {
                if (recorder.state !== "inactive") recorder.stop();
                release();
            },
            async stop() {
                releaseMonitor();
                if (recorder.state !== "inactive") recorder.stop();
                const blob = await result;
                if (!blob.size) throw new Error("No audio was recorded. Try recording a longer clip.");
                window.dispatchEvent(new CustomEvent("tab-audio:source-upload", {
                    detail: { name: "Voice recording", size: blob.size, type: blob.type },
                }));
                return decode(blob, "Voice recording");
            },
        };
    } catch (error) {
        release();
        throw error;
    }
}
