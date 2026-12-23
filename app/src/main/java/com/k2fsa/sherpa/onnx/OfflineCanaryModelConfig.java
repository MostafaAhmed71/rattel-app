package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineCanaryModelConfig {
    public String encoder = "";
    public String decoder = "";
    public String srcLang = "en";
    public String tgtLang = "en";
    public boolean usePnc = true;
}
