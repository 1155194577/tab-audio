async function decode(blob, name) {
    const data = await blob.arrayBuffer();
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
        return file ? decode(file, file.name) : null;
    } finally {
        picker.remove();
    }
}

export async function recordVoice() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        throw new Error("Microphone recording needs a supported browser on HTTPS or localhost.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const release = () => stream.getTracks().forEach(track => track.stop());
    try {
        const recorder = new MediaRecorder(stream);
        const chunks = [];
        recorder.addEventListener("dataavailable", event => {
            if (event.data.size) chunks.push(event.data);
        });
        recorder.start();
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
            async stop() {
                if (recorder.state !== "inactive") recorder.stop();
                const blob = await result;
                if (!blob.size) throw new Error("No audio was recorded. Try recording a longer clip.");
                return decode(blob, "Voice recording");
            },
        };
    } catch (error) {
        release();
        throw error;
    }
}
