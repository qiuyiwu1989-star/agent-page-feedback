// Capture only while the controller is recording. No audio is routed back to speakers.
class FeedbackMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.part = new Float32Array(1600);
    this.index = 0;
  }
  process(inputs) {
    const samples = inputs[0]?.[0];
    if (samples) for (const x of samples) {
      this.part[this.index++] = x;
      if (this.index === this.part.length) {
        this.port.postMessage(this.part);
        this.index = 0;
      }
    }
    return true;
  }
}
registerProcessor('feedback-mic', FeedbackMic);
