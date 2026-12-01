import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.File;
import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Collections;

class Sign {
    public static void main(String[] a) throws Exception {
        char[] password = "android".toCharArray();
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (FileInputStream input = new FileInputStream(a[0])) { store.load(input, password); }
        var key = (PrivateKey) store.getKey("quarkfarm", password);
        var cert = (X509Certificate) store.getCertificate("quarkfarm");
        var config = new ApkSigner.SignerConfig.Builder("QuarkFarm", key, Collections.singletonList(cert)).build();
        new ApkSigner.Builder(Collections.singletonList(config)).setInputApk(new File(a[1]))
            .setOutputApk(new File(a[2])).setV1SigningEnabled(true).setV2SigningEnabled(true).build().sign();
        var result = new ApkVerifier.Builder(new File(a[2])).build().verify();
        if (!result.isVerified() || !result.isVerifiedUsingV2Scheme()) throw new IllegalStateException(result.getErrors().toString());
        System.out.println("APK signature verified (v2)");
    }
}
