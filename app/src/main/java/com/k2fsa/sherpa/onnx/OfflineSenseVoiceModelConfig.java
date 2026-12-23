package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineSenseVoiceModelConfig {
    public String model = "";
    public String language = "";
    public boolean useInverseTextNormalization = true;
    public QnnConfig qnnConfig = new QnnConfig();
}
