package org.athlevo.app;

import android.os.Bundle;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getBridge().getWebView().setOverScrollMode(View.OVER_SCROLL_NEVER);
        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                // Capacitor swaps every failed page for the offline page. A 4xx page must stay: the
                // host's "verifying your browser" check is a 403 that clears itself once it has run.
                if (request.isForMainFrame() && response.getStatusCode() < 500) return;
                super.onReceivedHttpError(view, request, response);
            }
        });
    }
}
