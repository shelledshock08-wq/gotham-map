package com.charmcaster.lens;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

// The Charmcaster lens in a WebView. The bundled web app is served from the APK's assets
// over a virtual https origin (appassets.androidplatform.net) via WebViewAssetLoader, so the
// ES modules, the service worker and getUserMedia (camera) all work like on a real website.
public class MainActivity extends Activity {

    private WebView web;

    // ?local loads the MediaPipe runtime + models bundled in the APK (instant, offline).
    // &debug shows the perf line. Face + pose run on the GPU; the segmenter is pinned to the
    // CPU in JS because its GPU delegate crashes the WebView renderer on some Androids.
    private static final String URL =
        "https://appassets.androidplatform.net/assets/charmcaster/index.html?local&debug";
    // If the renderer crashes anyway, reload everything on the CPU so the app recovers (slower)
    // instead of freezing.
    private static final String SAFE_URL =
        "https://appassets.androidplatform.net/assets/charmcaster/index.html?local&cpu&debug";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String[] perms = { Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO };
        boolean need = false;
        for (String p : perms) {
            if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                need = true;
            }
        }
        if (need) {
            requestPermissions(perms, 1);
        }

        buildWebView(URL);
    }

    private void buildWebView(String url) {
        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        final WebView w = new WebView(this);
        w.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);

        w.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // The renderer process died (most likely a GPU-delegate crash). The dead WebView
                // can't be reused, so tear it down and rebuild in CPU-safe mode.
                if (web != null) {
                    ViewGroup parent = (ViewGroup) web.getParent();
                    if (parent != null) parent.removeView(web);
                    web.destroy();
                    web = null;
                }
                buildWebView(SAFE_URL);
                return true;
            }
        });

        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        request.grant(request.getResources());
                    }
                });
            }
        });

        web = w;
        setContentView(w);
        w.loadUrl(url);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (web != null) {
            web.reload();
        }
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
