package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineMoonshineModelConfig {
    public String preprocessor = "";
    public String encoder = "";
    public String uncachedDecoder = "";
    public String cachedDecoder = "";
    public String mergedDecoder = "";
    public QnnConfig qnnConfig = new QnnConfig();
}
