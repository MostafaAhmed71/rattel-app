package com.k2fsa.sherpa.onnx;

/* واجهة Java مطابقة لواجهة sherpa-onnx الرسمية (Apache-2.0) —
   الحقول بأسمائها لأن JNI يقرأها بالانعكاس. */
import android.content.res.AssetManager;

public class OfflineRecognizer {
    private long ptr;
    public final OfflineRecognizerConfig config;
    public OfflineRecognizer(OfflineRecognizerConfig config) {
        this.config = config;
        ptr = newFromFile(config);
        if (ptr == 0) throw new IllegalStateException(
                "Invalid OfflineRecognizerConfig: failed to create native OfflineRecognizer");
    }
    public OfflineStream createStream() { return new OfflineStream(createStream(ptr)); }
    public OfflineRecognizerResult getResult(OfflineStream stream) {
        return getResult(stream.ptr);
    }
    public void decode(OfflineStream stream) { decode(ptr, stream.ptr); }
    public void release() {
        if (ptr != 0) { delete(ptr); ptr = 0; }
    }
    private native void delete(long ptr);
    private native long createStream(long ptr);
    private native long createStreamWithHotwords(long ptr, String hotwords);
    private native void setConfig(long ptr, OfflineRecognizerConfig config);
    private native long newFromAsset(AssetManager assetManager, OfflineRecognizerConfig config);
    private native long newFromFile(OfflineRecognizerConfig config);
    private native void decode(long ptr, long streamPtr);
    private native OfflineRecognizerResult getResult(long streamPtr);
    public static native void prependAdspLibraryPath(String newPath);
    static { System.loadLibrary("sherpa-onnx-jni"); }
}
