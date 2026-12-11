use wasm_bindgen::{JsCast, JsValue, prelude::wasm_bindgen};
use web_sys::{Blob, BlobPropertyBag, Document, HtmlAnchorElement, Url};

#[wasm_bindgen(module = "/src/speech.js")]
extern "C" {
    #[wasm_bindgen(js_name = speakWord)]
    fn speak_word(text: &str) -> js_sys::Promise;
    #[wasm_bindgen(js_name = cancelSpeech)]
    pub fn cancel_speech();
}

pub fn speak(text: &str) -> std::sync::mpsc::Receiver<bool> {
    let (send, receive) = std::sync::mpsc::channel();
    let promise = speak_word(text);
    wasm_bindgen_futures::spawn_local(async move {
        let ok = wasm_bindgen_futures::JsFuture::from(promise)
            .await
            .ok()
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        let _ = send.send(ok);
    });
    receive
}

fn document() -> Option<Document> {
    web_sys::window()?.document()
}

pub fn download_wav(bytes: &[u8]) -> Result<(), String> {
    download(bytes, "tab-audio-edited.wav", "audio/wav")
}

pub fn download(bytes: &[u8], filename: &str, mime: &str) -> Result<(), String> {
    let document = document().ok_or("No browser document")?;
    let bytes = js_sys::Uint8Array::from(bytes);
    let parts = js_sys::Array::of1(&bytes);
    let result = (|| -> Result<(), JsValue> {
        let options = BlobPropertyBag::new();
        options.set_type(mime);
        let blob = Blob::new_with_u8_array_sequence_and_options(&parts, &options)?;
        let link: HtmlAnchorElement = document.create_element("a")?.dyn_into()?;
        let url = Url::create_object_url_with_blob(&blob)?;
        link.set_href(&url);
        link.set_download(filename);
        link.click();
        Url::revoke_object_url(&url)
    })();
    result.map_err(|error| format!("{error:?}"))
}
