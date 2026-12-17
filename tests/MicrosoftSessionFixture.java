import com.google.gson.*;
import io.github.headlesshq.headlessmc.auth.NoLogging;
import io.github.headlesshq.headlessmc.auth.ValidatedAccount;
import net.lenni0451.commons.httpclient.*;
import net.lenni0451.commons.httpclient.requests.*;
import net.raphimc.minecraftauth.MinecraftAuth;
import net.raphimc.minecraftauth.step.msa.StepMsaToken;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;

/** Offline fixture. Overrides every HTTP request; never uses credentials or the network. */
class MicrosoftSessionFixture {
    private static final String PROFILE = "fc233b7222f449d4831a1cc7536c12ca";
    private static final String OTHER = "3bcd86203a1c42f5b8193e9a1449741e";
    private static final String EXPIRES = "2099-01-01T00:00:00Z";

    static class Fake extends HttpClient {
        String expected, rotated, profile;
        int rejected, requests;
        KeyPair keys;
        Fake(String expected, String rotated, String profile, int rejected) throws Exception {
            this.expected = expected; this.rotated = rotated; this.profile = profile; this.rejected = rejected;
            var generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(1024);
            keys = generator.generateKeyPair();
        }
        @Override public HttpResponse execute(HttpRequest req) throws IOException {
            requests++;
            String host = req.getURL().getHost();
            String route = req.getURL().getPath();
            String response;
            if (host.equals("login.live.com") || host.equals("login.microsoftonline.com")) {
                String body = ((HttpContentRequest) req).getContent().getAsString();
                ensure(req.getMethod().equals("POST") && body.contains("grant_type=refresh_token"), "refresh grant");
                ensure(body.contains("refresh_token=" + expected) && body.contains("client_id=") && body.contains("scope="), "same OAuth application");
                if (rejected != 0) return response(req, rejected, "{\"error\":\"" +
                    (rejected == 400 ? "invalid_grant" : "temporarily_unavailable") + "\",\"error_description\":\"fixture\"}");
                response = "{\"expires_in\":3600,\"access_token\":\"fixture-ms\"" +
                    (rotated == null ? "" : ",\"refresh_token\":\"" + rotated + "\"") + "}";
            } else if (host.equals("device.auth.xboxlive.com")) {
                response = token("{\"xdi\":{\"did\":\"sample-device\"}}");
            } else if (host.equals("sisu.xboxlive.com")) {
                var user = token("{\"xui\":[{\"uhs\":\"42\"}]}");
                response = "{\"TitleToken\":" + token("{\"xti\":{\"tid\":\"fixture\"}}") +
                    ",\"UserToken\":" + user + ",\"AuthorizationToken\":" + user + "}";
            } else if (host.equals("api.minecraftservices.com") && route.equals("/launcher/login")) {
                response = "{\"access_token\":\"fixture-game\",\"token_type\":\"Bearer\",\"expires_in\":86400}";
            } else if (host.equals("api.minecraftservices.com") && route.equals("/minecraft/profile")) {
                response = "{\"id\":\"" + profile + "\",\"name\":\"FixturePlayer\",\"skins\":[{\"url\":\"https://example.invalid/skin\"}]}";
            } else if (host.equals("api.minecraftservices.com") && route.equals("/player/certificates")) {
                response = "{\"keyPair\":{\"privateKey\":\"" + Base64.getEncoder().encodeToString(keys.getPrivate().getEncoded()) +
                    "\",\"publicKey\":\"" + Base64.getEncoder().encodeToString(keys.getPublic().getEncoded()) +
                    "\"},\"expiresAt\":\"" + EXPIRES + "\",\"publicKeySignatureV2\":\"AA==\"}";
            } else {
                throw new AssertionError("Unexpected fixture endpoint");
            }
            return response(req, 200, response);
        }
    }
    static String token(String claims) {
        return "{\"NotAfter\":\"" + EXPIRES + "\",\"Token\":\"fixture-xbox\",\"DisplayClaims\":" + claims + "}";
    }
    static HttpResponse response(HttpRequest req, int code, String body) {
        return new HttpResponse(req.getURL(), code, body.getBytes(StandardCharsets.UTF_8), Map.of("Content-Type", List.of("application/json")));
    }
    static void ensure(boolean value, String what) { if (!value) throw new AssertionError(what); }
    static int result(JsonObject input, Fake fake) throws Exception {
        try { MicrosoftSession.refresh(input, fake); return 0; }
        catch (Exception e) { return MicrosoftSession.refreshExit(e); }
    }
    public static void main(String[] args) throws Exception {
        var flow = MinecraftAuth.JAVA_DEVICE_CODE_LOGIN;
        var initial = flow.getFromInput(NoLogging.INSTANCE, new Fake("fixture-seed", "fixture-first", PROFILE, 0),
            new StepMsaToken.RefreshToken("fixture-seed"));
        var legacy = new ValidatedAccount(initial, "42").toJson();
        var fake = new Fake("fixture-first", "fixture-rotated", PROFILE, 0);
        var refreshed = MicrosoftSession.refresh(legacy.deepCopy(), fake);
        ensure(fake.requests == 6 && refreshed.toString().contains("fixture-rotated"), "full pipeline and token rotation");
        var again = MicrosoftSession.refresh(refreshed.deepCopy(), new Fake("fixture-rotated", null, PROFILE, 0));
        ensure(again.toString().contains("fixture-rotated"), "old refresh token retained if response omits one");
        ensure(ValidatedAccount.fromJson(again.deepCopy()).getName().equals("FixturePlayer"), "launcher can parse refreshed store");
        ensure(result(legacy.deepCopy(), new Fake("fixture-first", null, PROFILE, 400)) == 10, "revoked grant requires sign-in");
        ensure(result(legacy.deepCopy(), new Fake("fixture-first", null, PROFILE, 503)) == 12, "temporary outage is retryable");
        ensure(result(legacy.deepCopy(), new Fake("fixture-first", null, OTHER, 0)) == 12, "wrong profile is not applied");
        if (args.length == 1) {
            var arr = new JsonArray(); arr.add(again);
            var store = new JsonObject(); store.add("accounts", arr);
            Files.writeString(Path.of(args[0]), store.toString());
        }
        System.out.println("Microsoft refresh, exchanges, rotation, rejection, retry and identity verified offline");
    }
}
