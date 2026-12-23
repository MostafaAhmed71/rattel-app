package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class QnnConfig {
    public String backendLib = "";
    public String contextBinary = "";
    public String systemLib = "";
    public boolean htpPerfMode = false;
}
