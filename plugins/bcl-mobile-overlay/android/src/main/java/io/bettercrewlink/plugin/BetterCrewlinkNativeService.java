package io.bettercrewlink.plugin;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.ResultReceiver;
import androidx.core.app.NotificationCompat;

/** Started while the activity is visible, and kept for the entire voice session. */
public class BetterCrewlinkNativeService extends Service {
    public static final String START = "START";
    public static final String UPDATE = "UPDATE";
    public static final String REFRESH = "REFRESH";
    public static final String MUTEAUDIO = "MUTEAUDIO";
    public static final String MUTEMICROPHONE = "MUTEMICROPHONE";
    public static final String DISCONNECT = "DISCONNECT";
    private static final String CHANNEL = "bettercrewlink-voice";
    private static final int NOTIFICATION_ID = 574543954;
    private PowerManager.WakeLock wakeLock;
    private boolean running;
    private boolean audioMuted;
    private boolean micMuted;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        // Never restart a microphone session after process death without a user connection.
        if (intent == null) { stopSelf(); return START_NOT_STICKY; }
        String action = intent.getAction();
        if (START.equals(action)) {
            ResultReceiver result = intent.getParcelableExtra("result");
            try {
                if (!running) {
                    NotificationManager manager = getSystemService(NotificationManager.class);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        NotificationChannel channel = new NotificationChannel(CHANNEL, "バックグラウンド通話", NotificationManager.IMPORTANCE_LOW);
                        channel.setSound(null, null);
                        manager.createNotificationChannel(channel);
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                    } else { startForeground(NOTIFICATION_ID, notification()); }
                    PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
                    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, getPackageName() + ":voice");
                    wakeLock.acquire();
                    running = true;
                }
                if (result != null) result.send(0, Bundle.EMPTY);
            } catch (Exception error) {
                Bundle data = new Bundle();
                data.putString("message", error.getMessage());
                if (result != null) result.send(1, data);
                stopSelf();
            }
        } else if (running && UPDATE.equals(action)) {
            audioMuted = intent.getBooleanExtra("audiomuted", false);
            micMuted = intent.getBooleanExtra("micmuted", false);
            getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, notification());
        } else if (running && (REFRESH.equals(action) || MUTEAUDIO.equals(action) || MUTEMICROPHONE.equals(action) || DISCONNECT.equals(action))) {
            BetterCrewlinkNativeServicePlugin.dispatchAction(action);
            if (DISCONNECT.equals(action)) stopSelf();
        } else if (!running) { stopSelf(); }
        return START_NOT_STICKY;
    }

    private PendingIntent action(String action) {
        return PendingIntent.getService(this, action.hashCode(),
            new Intent(this, BetterCrewlinkNativeService.class).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification notification() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent open = PendingIntent.getActivity(this, 0, launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("タヌキのベタクルmobile")
            .setContentText("通話を継続中です。Among Usを開いて遊べます。")
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setSilent(true)
            .addAction(0, micMuted ? "マイクON" : "マイクOFF", action(MUTEMICROPHONE))
            .addAction(0, audioMuted ? "音声ON" : "音声OFF", action(MUTEAUDIO))
            .addAction(0, "切断", action(DISCONNECT))
            .build();
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override public void onDestroy() {
        running = false;
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
