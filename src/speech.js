let finish;

export function cancelSpeech() {
    finish?.(false);
    globalThis.speechSynthesis?.cancel();
}

export function speakWord(text) {
    return new Promise(resolve => {
        if (!globalThis.speechSynthesis || !globalThis.SpeechSynthesisUtterance) {
            resolve(false);
            return;
        }
        const utterance = new SpeechSynthesisUtterance(text);
        const done = ok => {
            clearTimeout(timeout);
            if (finish === done) finish = undefined;
            resolve(ok);
        };
        const timeout = setTimeout(() => {
            done(false);
            globalThis.speechSynthesis.cancel();
        }, 10000);
        finish = done;
        utterance.onend = () => done(true);
        utterance.onerror = () => done(false);
        try {
            globalThis.speechSynthesis.speak(utterance);
        } catch {
            done(false);
        }
    });
}
