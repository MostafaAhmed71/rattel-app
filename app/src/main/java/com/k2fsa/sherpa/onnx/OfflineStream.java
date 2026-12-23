package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
public class OfflineStream {
    public long ptr;
    public OfflineStream(long ptr) {
        if (ptr == 0) throw new IllegalStateException("Failed to create native OfflineStream");
        this.ptr = ptr;
    }
    public void acceptWaveform(float[] samples, int sampleRate) {
        acceptWaveform(ptr, samples, sampleRate);
    }
    public void release() {
        if (ptr != 0) { delete(ptr); ptr = 0; }
    }
    private native void acceptWaveform(long ptr, float[] samples, int sampleRate);
    private native void setOption(long ptr, String key, String value);
    private native String getOption(long ptr, String key);
    private native void delete(long ptr);
    static { System.loadLibrary("sherpa-onnx-jni"); }
}
