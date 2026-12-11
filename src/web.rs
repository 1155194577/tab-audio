use crate::{app::Editor, edit};
use eframe::egui;
use std::sync::Arc;
use wasm_bindgen::{JsCast, JsValue, prelude::wasm_bindgen};
use web_sys::{Blob, BlobPropertyBag, Document, HtmlAnchorElement, HtmlCanvasElement, Url};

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

pub fn start() {
    wasm_bindgen_futures::spawn_local(async {
        let Some(document) = document() else { return };
        let result = mount(&document).await;
        if let Some(status) = document.get_element_by_id("loading") {
            match result {
                Ok(()) => status.remove(),
                Err(error) => {
                    status.set_text_content(Some(&format!("Could not start Tab Audio: {error:?}")))
                }
            }
        }
    });
}

fn document() -> Option<Document> {
    web_sys::window()?.document()
}

async fn mount(document: &Document) -> Result<(), JsValue> {
    let canvas: HtmlCanvasElement = document
        .get_element_by_id("tab-audio")
        .ok_or("Missing editor canvas")?
        .dyn_into()?;
    let scroll_canvas = canvas.clone();
    let options = eframe::WebOptions {
        should_prevent_default: Box::new(move |event| {
            let page_can_scroll = || {
                web_sys::window()
                    .and_then(|window| window.inner_height().ok()?.as_f64())
                    .is_some_and(|height| f64::from(scroll_canvas.client_height()) > height)
            };
            !matches!(event, egui::Event::MouseWheel { modifiers, .. }
                if modifiers.is_none() && page_can_scroll())
        }),
        ..Default::default()
    };
    let runner = eframe::WebRunner::new();
    runner
        .start(
            canvas.clone(),
            options,
            Box::new(|cc| {
                cc.egui_ctx.set_theme(egui::Theme::Dark);
                let (audio, words, title) = crate::demo().map_err(|error| error.to_string())?;
                edit::validate(&words, audio.duration()).map_err(|error| error.to_string())?;
                let suggestions = edit::suggestions(&words, |gap| {
                    audio.breath_in(gap, |gap| audio.energy_speech(gap))
                });
                Ok(Box::new(Editor::new(
                    &cc.egui_ctx,
                    Arc::new(audio),
                    words,
                    suggestions,
                    title,
                )))
            }),
        )
        .await?;
    canvas.focus()?;
    Ok(())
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
