package local.hmc.money;

import net.fabricmc.api.ClientModInitializer;
import java.lang.reflect.Method;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Reports only the balance already displayed in the DonutSMP sidebar. */
public final class DonutBalance implements ClientModInitializer {
    private static final Pattern HOST = Pattern.compile("donutsmp\\.net\\.?(?::25565)?", Pattern.CASE_INSENSITIVE);
    private static final String VALUE = "\\$\\s*((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?)(?:\\s*([KMBT]))?";
    private static final String LABEL = "[^a-z0-9$]*\\b(?:balance|money|bal)\\b\\s*[:：]?\\s*";
    private static final Pattern AMOUNT = Pattern.compile(VALUE, Pattern.CASE_INSENSITIVE);
    private static final Pattern LABELED_AMOUNT = Pattern.compile(LABEL + VALUE, Pattern.CASE_INSENSITIVE);
    private static final Pattern LABEL_ONLY = Pattern.compile(LABEL, Pattern.CASE_INSENSITIVE);
    private static final Pattern COLOR = Pattern.compile("§[0-9a-fk-orx]", Pattern.CASE_INSENSITIVE);
    private static final Pattern USERNAME = Pattern.compile("[A-Za-z0-9_]{3,16}");

    record SidebarLine(String label, String score) {}
    private record Row(String owner, int order, SidebarLine line) {}
    private record SidebarRead(String amount, String shape) {}
    private record Sample(boolean connected, String amount) {
        private static final Sample OFF = new Sample(false, null);

        void emit() {
            // amount is validated against AMOUNT and contains no JSON metacharacters.
            System.out.println("HMC_DONUT_BALANCE_V1 {\"connected\":" + connected + ",\"amount\":"
                + (amount == null ? "null" : "\"" + amount + "\"") + "}");
        }
    }

    @Override public void onInitializeClient() {
        try {
            startReader();
            System.out.println("HMC_DONUT_BALANCE_READY");
        } catch (ReflectiveOperationException | LinkageError ignored) {
            System.err.println("HMC_DONUT_BALANCE_UNAVAILABLE Mapping mismatch.");
        }
    }

    private void startReader() throws ReflectiveOperationException {
        // Fabric's intermediary names for 1.21.11, checked against Yarn 1.21.11+build.6.
        var clientClass = Class.forName("net.minecraft.class_310");
        var getClient = clientClass.getMethod("method_1551");
        var worldField = clientClass.getField("field_1687");
        var playerField = clientClass.getField("field_1724");
        var getServer = clientClass.getMethod("method_1558");
        var serverAddress = getServer.getReturnType().getField("field_3761");
        var getProfile = playerField.getType().getMethod("method_7334");
        var profileName = getProfile.getReturnType().getMethod("name");
        var getScoreboard = worldField.getType().getMethod("method_8428");
        var scoreboard = getScoreboard.getReturnType();
        var displaySlot = Class.forName("net.minecraft.class_8646");
        var sidebar = displaySlot.getField("field_45157").get(null);
        var objective = scoreboard.getMethod("method_1189", displaySlot);
        var teamColor = Class.forName("net.minecraft.class_270").getMethod("method_1202");
        var teamSidebar = displaySlot.getMethod("method_52622", teamColor.getReturnType());
        var entries = scoreboard.getMethod("method_1184", objective.getReturnType());
        var getTeam = scoreboard.getMethod("method_1164", String.class);
        var entry = Class.forName("net.minecraft.class_9011");
        var owner = entry.getMethod("comp_2127");
        var order = entry.getMethod("comp_2128");
        var hidden = entry.getMethod("method_55385");
        var entryName = entry.getMethod("method_55387");
        var decorate = getTeam.getReturnType().getMethod("method_1142",
            Class.forName("net.minecraft.class_270"), entryName.getReturnType());
        var plainText = entryName.getReturnType().getMethod("getString");
        var objectiveName = objective.getReturnType().getMethod("method_1114");
        var numberFormat = Class.forName("net.minecraft.class_9022");
        var defaultFormat = Class.forName("net.minecraft.class_9025").getField("field_47567").get(null);
        var objectiveFormat = objective.getReturnType().getMethod("method_55380", numberFormat);
        var formattedScore = entry.getMethod("method_55386", numberFormat);

        var queued = new AtomicBoolean();
        var timer = Executors.newSingleThreadScheduledExecutor(task -> {
            var thread = new Thread(task, "Dashboard balance reader");
            thread.setDaemon(true);
            return thread;
        });
        timer.scheduleWithFixedDelay(new Runnable() {
            private Sample previous = Sample.OFF;
            private long lastEmit;
            private String previousShape;

            @Override public void run() {
                try {
                    Object client = getClient.invoke(null);
                    if (!(client instanceof Executor executor) || !queued.compareAndSet(false, true)) return;
                    executor.execute(() -> {
                        try {
                            Object world = worldField.get(client);
                            Object player = playerField.get(client);
                            Object server = getServer.invoke(client);
                            Sample sample = Sample.OFF;
                            if (world != null && player != null && server != null && isDonut((String) serverAddress.get(server))) {
                                String username = (String) profileName.invoke(getProfile.invoke(player));
                                Object board = getScoreboard.invoke(world);
                                Object team = username == null ? null : getTeam.invoke(board, username);
                                Object slot = team == null ? null : teamSidebar.invoke(null, teamColor.invoke(team));
                                Object display = slot == null ? null : objective.invoke(board, slot);
                                String slotKind = display == null ? "default" : "team";
                                if (display == null) display = objective.invoke(board, sidebar);
                                SidebarRead result = display == null ? new SidebarRead(null, "slot=none")
                                    : readSidebar(board, entries.invoke(board, display), objectiveName.invoke(display), username,
                                        objectiveFormat.invoke(display, defaultFormat), hidden, owner, order, entryName, getTeam,
                                        decorate, formattedScore, plainText, slotKind);
                                if (!Objects.equals(result.shape, previousShape)) {
                                    // No raw title, entry, score, account, coordinates or text emitted.
                                    System.out.println("HMC_DONUT_BALANCE_SHAPE " + result.shape);
                                    previousShape = result.shape;
                                }
                                sample = new Sample(true, result.amount);
                            } else {
                                previousShape = null;
                            }
                            long now = System.nanoTime();
                            if (!sample.equals(previous) || (sample.connected && now - lastEmit >= TimeUnit.SECONDS.toNanos(30))) {
                                sample.emit();
                                previous = sample;
                                lastEmit = now;
                            }
                        } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) {
                            if (previous.connected) Sample.OFF.emit();
                            timer.shutdown();
                        } finally { queued.set(false); }
                    });
                } catch (ReflectiveOperationException | RuntimeException ignored) {
                    timer.shutdown();
                }
            }
        }, 0, 2, TimeUnit.SECONDS);
    }

    private static SidebarRead readSidebar(Object board, Object scores, Object title, String username, Object format,
        Method hidden, Method owner, Method order, Method entryName, Method getTeam, Method decorate,
        Method formattedScore, Method plainText, String slotKind) throws ReflectiveOperationException {
        if (!(scores instanceof Collection<?> entries)) return new SidebarRead(null, "slot=" + slotKind + " rows=unknown");
        if (entries.size() > 4096) return new SidebarRead(null, "slot=" + slotKind + " rows=over-limit");
        var rows = new ArrayList<Row>();
        for (Object entry : entries) {
            if ((boolean) hidden.invoke(entry)) continue;
            String key = (String) owner.invoke(entry);
            Object name = entryName.invoke(entry);
            Object text = decorate.invoke(null, getTeam.invoke(board, key), name);
            Object score = formattedScore.invoke(entry, format);
            rows.add(new Row(key, (int) order.invoke(entry), new SidebarLine((String) plainText.invoke(text),
                (String) plainText.invoke(score))));
        }
        rows.sort(Comparator.comparingInt(Row::order).reversed().thenComparing(Row::owner, String.CASE_INSENSITIVE_ORDER));
        var visible = rows.stream().limit(15).map(Row::line).toList();
        String titleText = (String) plainText.invoke(title);
        String amount = parseSidebar(visible, titleText, username);
        return new SidebarRead(amount, sidebarShape(visible, titleText, username, slotKind, entries.size(), rows.size(), amount != null));
    }

    static boolean isDonut(String address) {
        return address != null && HOST.matcher(address).matches();
    }

    static String parseBalance(List<String> sidebar, String title, String username) {
        return parseSidebar(sidebar.stream().map(label -> new SidebarLine(label, "")).toList(), title, username);
    }

    static String parseSidebar(List<SidebarLine> sidebar, String title, String username) {
        if (sidebar.size() > 32) return null;
        var rows = sidebar.stream().map(row -> new SidebarLine(clean(row.label), clean(row.score))).toList();
        String player = username != null && USERNAME.matcher(username).matches() ? username : null;
        boolean titled = player != null && clean(title).equalsIgnoreCase(player);
        var found = new HashSet<String>();
        for (int i = 0; i < rows.size(); i++) {
            SidebarLine row = rows.get(i);
            SidebarLine previous = i == 0 ? new SidebarLine("", "") : rows.get(i - 1);
            boolean nearbyPlayer = player != null && (row.label.equalsIgnoreCase(player)
                || previous.label.equalsIgnoreCase(player) || visible(previous).equalsIgnoreCase(player));
            boolean labelBefore = LABEL_ONLY.matcher(previous.label).matches() || LABEL_ONLY.matcher(visible(previous)).matches();
            for (String text : List.of(row.label, row.score, visible(row))) {
                collect(LABELED_AMOUNT.matcher(text), found);
                if (titled || nearbyPlayer || labelBefore) collect(AMOUNT.matcher(text), found);
            }
        }
        return found.size() == 1 ? found.iterator().next() : null;
    }

    private static String visible(SidebarLine row) {
        return (row.label + " " + row.score).strip();
    }

    private static void collect(Matcher match, HashSet<String> found) {
        if (match.matches()) {
            String value = "$" + match.group(1) + Objects.toString(match.group(2), "").toUpperCase(Locale.ROOT);
            if (value.length() <= 28) found.add(value);
        }
    }

    static String sidebarShape(List<SidebarLine> rows, String title, String username, String slot, int total, int visible, boolean match) {
        boolean ownTitle = username != null && clean(title).equalsIgnoreCase(username);
        int nameRows = 0, currencyRows = 0, dollarRows = 0, fixedAmountRows = 0, shapeAmountRows = 0, privateGlyphRows = 0;
        for (SidebarLine row : rows) {
            String label = clean(row.label), score = clean(row.score);
            String line = label + " " + score;
            if (username != null && (label.equalsIgnoreCase(username) || line.strip().equalsIgnoreCase(username))) nameRows++;
            if (line.codePoints().anyMatch(cp -> Character.getType(cp) == Character.CURRENCY_SYMBOL)) currencyRows++;
            if (line.indexOf('$') >= 0) dollarRows++;
            if (AMOUNT.matcher(score).matches()) fixedAmountRows++;
            if (Pattern.matches(".*[0-9](?:\\.[0-9]+)?[KMBT]\\s*$", line)) shapeAmountRows++;
            if (line.codePoints().anyMatch(cp -> Character.getType(cp) == Character.PRIVATE_USE)) privateGlyphRows++;
        }
        return "slot=" + slot + " total=" + total + " visible=" + visible + " drawn=" + rows.size() + " titleSelf=" + ownTitle
            + " nameRows=" + nameRows + " currencyRows=" + currencyRows + " dollarRows=" + dollarRows + " formattedAmounts=" + fixedAmountRows
            + " abbreviatedRows=" + shapeAmountRows + " privateGlyphRows=" + privateGlyphRows + " matched=" + match;
    }

    private static String clean(String text) {
        if (text == null || text.length() > 180) return "";
        String clean = COLOR.matcher(Normalizer.normalize(text, Normalizer.Form.NFKC)).replaceAll("");
        String small = "ᴀʙᴄᴇʟᴍɴᴏʏ", normal = "abcelmnoy";
        for (int i = 0; i < small.length(); i++) clean = clean.replace(small.charAt(i), normal.charAt(i));
        return clean.replaceAll("[\\p{Zs}]+", " ").strip();
    }
}
