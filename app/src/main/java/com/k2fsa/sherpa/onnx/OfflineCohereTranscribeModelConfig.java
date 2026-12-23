package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineCohereTranscribeModelConfig {
    public String encoder = "";
    public String decoder = "";
    public String language = "";
    public boolean usePunct = true;
    public boolean useItn = true;
}
