package android.webkit;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

// 编译期占位：真机 android.jar 缺 android.webkit.JavascriptInterface。
// 只用于 javac 编译通过，不打包进 dex；运行时由平台提供真实注解类。
@Retention(RetentionPolicy.RUNTIME)
@Target({ElementType.METHOD})
public @interface JavascriptInterface {
}
