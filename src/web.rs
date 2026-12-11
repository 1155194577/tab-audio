use wasm_bindgen::{JsCast, JsValue};
use web_sys::{Blob, BlobPropertyBag, Document, HtmlAnchorElement, Url};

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
