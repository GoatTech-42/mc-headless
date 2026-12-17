import com.google.gson.*;
import io.github.headlesshq.headlessmc.auth.NoLogging;
import io.github.headlesshq.headlessmc.auth.ValidatedAccount;
import io.github.headlesshq.headlessmc.launcher.auth.AccountValidator;
import net.raphimc.minecraftauth.MinecraftAuth;
import net.lenni0451.commons.httpclient.HttpClient;
import net.raphimc.minecraftauth.responsehandler.exception.MsaRequestException;
import net.raphimc.minecraftauth.step.msa.StepMsaDeviceCode;
import net.raphimc.minecraftauth.step.msa.StepMsaToken;

import java.nio.file.*;
import java.util.Set;
import java.util.logging.LogManager;

/** Auth only. Uses the MinecraftAuth bundled in the verified HeadlessMC 2.10 launcher. */
class MicrosoftSession {
    public static void main(String[] args) {
        LogManager.getLogManager().reset();
        MinecraftAuth.LOGGER = NoLogging.INSTANCE;
        try {
            Path file = Path.of(args[1]);
            var oauth = MinecraftAuth.JAVA_DEVICE_CODE_LOGIN;
            var http = MinecraftAuth.createHttpClient();
            ValidatedAccount account;
            if (args[0].equals("device")) {
                var session = oauth.getFromInput(NoLogging.INSTANCE, http,
                    new StepMsaDeviceCode.MsaDeviceCodeCallback(c -> {
                        // Only the human verification URL, never the OAuth device credential.
                        String url = c.getDirectVerificationUri();
                        if (url.matches("https://(?:www\\.)?microsoft\\.com/link\\?otc=[A-Z0-9-]{6,16}")) {
                            System.out.println(url);
                        }
                    }));
                account = new AccountValidator().validate(session);
            } else if (args[0].equals("refresh")) {
                JsonObject original = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
                JsonObject updated = refresh(original, http);
                Files.writeString(file, updated.toString(), StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING);
                return;
            } else {
                throw new IllegalArgumentException();
            }
            Files.writeString(file, account.toJson().toString(), StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING);
        } catch (Exception e) {
            // Never print provider response bodies, exception messages or token data.
            System.exit(args[0].equals("refresh") ? refreshExit(e) : 12);
        }
    }

    static JsonObject refresh(JsonObject original, HttpClient http) throws Exception {
        JsonObject oldMsa = findMsa(original);
        if (!hasRefresh(oldMsa)) throw new SignInRequired();
        var oldAccount = ValidatedAccount.fromJson(original);
        String refresh = oldMsa.get("refreshToken").getAsString();
        // Same OAuth app/scopes as device sign-in. MinecraftAuth sends
        // grant_type=refresh_token, then runs the Xbox and Minecraft exchanges.
        var session = MinecraftAuth.JAVA_DEVICE_CODE_LOGIN.getFromInput(NoLogging.INSTANCE, http,
            new StepMsaToken.RefreshToken(refresh));
        if (!oldAccount.getSession().getMcProfile().getId().equals(session.getMcProfile().getId())) {
            throw new IllegalStateException();
        }
        JsonObject updated = new ValidatedAccount(session, oldAccount.getXuid()).toJson();
        JsonObject msa = findMsa(updated);
        if (msa == null) throw new IllegalStateException();
        if (!hasRefresh(msa)) msa.addProperty("refreshToken", refresh);
        return updated;
    }

    static int refreshExit(Exception e) {
        for (Throwable cause = e; cause != null; cause = cause.getCause()) {
            if (cause instanceof SignInRequired || (cause instanceof MsaRequestException msa &&
                Set.of("invalid_grant", "interaction_required", "login_required", "consent_required").contains(msa.getError()))) return 10;
        }
        return 12;
    }

    private static boolean hasRefresh(JsonObject msa) {
        return msa != null && msa.has("refreshToken") && !msa.get("refreshToken").isJsonNull()
            && !msa.get("refreshToken").getAsString().isBlank();
    }

    private static class SignInRequired extends Exception {}

    private static JsonObject findMsa(JsonObject object) {
        if (object.has("msaToken") && object.get("msaToken").isJsonObject()) return object.getAsJsonObject("msaToken");
        for (var entry : object.entrySet()) {
            if (entry.getValue().isJsonObject()) {
                var found = findMsa(entry.getValue().getAsJsonObject());
                if (found != null) return found;
            }
        }
        return null;
    }
}
