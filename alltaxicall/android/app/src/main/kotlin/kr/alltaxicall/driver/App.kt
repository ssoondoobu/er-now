package kr.alltaxicall.driver

import android.app.Application
import android.content.Context

class App : Application() {
    val desk: Desk by lazy { Desk(this) }
}

val Context.desk: Desk get() = (applicationContext as App).desk
