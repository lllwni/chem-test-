(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;
  const PREFERRED_CHINESE_VOICE = "Microsoft Yunxia Online (Natural) - Chinese (Mainland)";
  let autoRead = false;

  function supported() {
    return Boolean(
      window.speechSynthesis
      && typeof window.speechSynthesis.speak === "function"
      && typeof window.SpeechSynthesisUtterance === "function"
    );
  }

  function plainText(value) {
    if (BioApp.Renderer && typeof BioApp.Renderer.text === "function") {
      return BioApp.Renderer.text(value);
    }
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  function preferredVoice(voices) {
    return (voices || []).find((voice) => voice.name === PREFERRED_CHINESE_VOICE)
      || (voices || []).find((voice) => /Microsoft Yunxia Online \(Natural\)/i.test(voice.name || ""))
      || (voices || []).find((voice) => /^zh(?:-|_)CN$/i.test(voice.lang || ""))
      || (voices || []).find((voice) => /^zh(?:-|_)/i.test(voice.lang || ""))
      || null;
  }

  function speak(value) {
    const text = plainText(value);
    if (!text || !supported()) return false;

    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = 0.95;
    utterance.pitch = 1;
    const voices = typeof window.speechSynthesis.getVoices === "function"
      ? window.speechSynthesis.getVoices()
      : [];
    const voice = preferredVoice(voices);
    if (voice) utterance.voice = voice;

    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  }

  function stop() {
    if (supported() && typeof window.speechSynthesis.cancel === "function") {
      window.speechSynthesis.cancel();
    }
  }

  function setAutoRead(enabled) {
    autoRead = Boolean(enabled);
    if (!autoRead) stop();
  }

  BioApp.Speech = {
    supported,
    speechText: plainText,
    speak,
    stop,
    setAutoRead,
    isAutoRead() {
      return autoRead;
    }
  };
})();
