package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineNemoEncDecCtcModelConfig {
    public String model = "";
    public QnnConfig qnnConfig = new QnnConfig();
}
