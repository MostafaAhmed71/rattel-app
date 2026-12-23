package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineWhisperModelConfig {
    public String encoder = "";
    public String decoder = "";
    public String language = "en";
    public String task = "transcribe";
    public int tailPaddings = 1000;
    public boolean enableTokenTimestamps = false;
    public boolean enableSegmentTimestamps = false;
    public QnnConfig qnnConfig = new QnnConfig();
}
