package com.mjgroup.remoteapp;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.inputmethodservice.InputMethodService;
import android.os.Build;
import android.view.KeyEvent;
import android.view.inputmethod.InputConnection;

/** A keyboard for tests only, in an APK of its own. It types and deletes like the keyboards on phones, told by adb. See android/test/phone.mjs. */
public class Keyboard extends InputMethodService {
    private final BroadcastReceiver orders = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent order) {
            InputConnection field = getCurrentInputConnection();
            if (field == null) return;
            String text = order.getStringExtra("text");
            if (text != null) field.commitText(text, 1);
            // Keyboards delete in one of these two ways.
            else if (order.getBooleanExtra("key", false)) sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL);
            else field.deleteSurroundingText(1, 0);
        }
    };

    @Override
    @SuppressLint("UnspecifiedRegisterReceiverFlag") // Android 11 and 12 have no flag
    public void onCreate() {
        super.onCreate();
        IntentFilter filter = new IntentFilter("remoteapp.keyboard");
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(orders, filter, Context.RECEIVER_EXPORTED);
        else registerReceiver(orders, filter);
    }

    @Override
    public void onDestroy() {
        unregisterReceiver(orders);
        super.onDestroy();
    }
}
