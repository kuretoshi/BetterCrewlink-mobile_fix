package io.bettercrewlink.plugin;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.provider.Settings;
import android.view.View;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;

@CapacitorPlugin(name = "BetterCrewlinkNativeService")
public class BetterCrewlinkNativeServicePlugin extends Plugin {
    private static WeakReference<Bridge> activeBridge = new WeakReference<>(null);
    private boolean overlayShown;
    private boolean running;

    static void dispatchAction(String action) {
        dispatchWindowEvent("bettercrewlink_notification", action);
    }

    static void dispatchWindowEvent(String event, String action) {
        Bridge bridge = activeBridge.get();
        if (bridge != null) {
            JSObject payload = new JSObject();
            payload.put("action", action);
            bridge.triggerWindowJSEvent(event, payload.toString());
        }
    }

    @PluginMethod public void startBackground(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                call.reject("アプリを前面にしてから接続してください。");
                return;
            }
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                call.reject("マイクの使用を許可してから接続してください。");
                return;
            }
            activeBridge = new WeakReference<>(bridge);
            Intent intent = new Intent(getContext(), BetterCrewlinkNativeService.class).setAction(BetterCrewlinkNativeService.START);
            intent.putExtra("result", new ResultReceiver(new Handler(Looper.getMainLooper())) {
                @Override protected void onReceiveResult(int code, Bundle data) {
                    if (code == 0) {
                        running = true;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            bridge.getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
                        }
                        call.resolve();
                    }
                    else { call.reject("バックグラウンド通話を開始できませんでした: " + data.getString("message", "")); }
                }
            });
            try { ContextCompat.startForegroundService(getContext(), intent); }
            catch (Exception error) { call.reject("バックグラウンド通話を開始できませんでした。", error); }
        });
    }

    @PluginMethod public void showNotification(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!running) { call.resolve(); return; }
            boolean audioMuted = call.getBoolean("audiomuted", false);
            boolean micMuted = call.getBoolean("micmuted", false);
            boolean overlayEnabled = call.getBoolean("overlayEnabled", false);
            Context context = getContext();
            context.startService(new Intent(context, BetterCrewlinkNativeService.class)
                .setAction(BetterCrewlinkNativeService.UPDATE)
                .putExtra("audiomuted", audioMuted).putExtra("micmuted", micMuted));
            OverlayService.updateMuteIcons(micMuted, audioMuted);
            if (overlayEnabled && !overlayShown) {
                if (!Settings.canDrawOverlays(context)) {
                    bridge.triggerWindowJSEvent("overlay_permission_missing", "{}");
                    if (getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                        getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:" + context.getPackageName())));
                    }
                } else {
                    context.startService(new Intent(context, OverlayService.class));
                    overlayShown = true;
                }
            }
            if (overlayShown) OverlayService.HideShow(!overlayEnabled);
            call.resolve();
        });
    }

    @PluginMethod public void showTalking(PluginCall call) {
        OverlayService.setVisible(call.getInt("color", -1), call.getBoolean("talking", false));
        call.resolve();
    }

    @PluginMethod public void disconnect(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            running = false;
            getContext().stopService(new Intent(getContext(), BetterCrewlinkNativeService.class));
            if (overlayShown) {
                OverlayService.HideShow(true);
                getContext().stopService(new Intent(getContext(), OverlayService.class));
                overlayShown = false;
            }
            activeBridge.clear();
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        getContext().stopService(new Intent(getContext(), BetterCrewlinkNativeService.class));
        getContext().stopService(new Intent(getContext(), OverlayService.class));
        activeBridge.clear();
    }

    @Override protected void handleOnStop() {
        // Keep game-state messages and Web Audio processing active during an ongoing call.
        // Android can mark the WebView hidden after the activity's pause callback.
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (running && !getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                bridge.getWebView().dispatchWindowVisibilityChanged(View.VISIBLE);
            }
        }, 500);
    }
}
