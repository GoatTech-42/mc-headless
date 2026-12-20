package local.hmc.rendered;

import java.util.Locale;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import net.fabricmc.api.ClientModInitializer;

/** Read-only farm target guard. Does not move the camera, interact or send packets. */
public final class RenderedAim implements ClientModInitializer {
    @Override public void onInitializeClient() {
        try { start(); }
        catch (ReflectiveOperationException | LinkageError ignored) {
            System.err.println("HMC_RENDERED_TARGET_UNAVAILABLE Mapping mismatch.");
        }
    }

    private void start() throws ReflectiveOperationException {
        var clientClass = Class.forName("net.minecraft.class_310");
        var blockHit = Class.forName("net.minecraft.class_3965");
        var blockRegistry = Class.forName("net.minecraft.class_7923").getField("field_41175").get(null);
        var registryId = Class.forName("net.minecraft.class_2378").getMethod("method_10221", Object.class);
        var getClient = clientClass.getMethod("method_1551");
        var player = clientClass.getField("field_1724");
        var world = clientClass.getField("field_1687");
        var target = clientClass.getField("field_1765");
        var screen = clientClass.getField("field_1755");
        var overlay = clientClass.getMethod("method_18506");
        var getPitch = player.getType().getMethod("method_36455");
        var getPos = blockHit.getMethod("method_17777");
        var getState = Class.forName("net.minecraft.class_1922").getMethod("method_8320", getPos.getReturnType());
        var getBlock = getState.getReturnType().getMethod("method_26204");
        var queued = new AtomicBoolean();
        var timer = Executors.newSingleThreadScheduledExecutor(task -> {
            Thread thread = new Thread(task, "Dashboard rendered aim observer");
            thread.setDaemon(true);
            return thread;
        });
        timer.scheduleWithFixedDelay(() -> {
            try {
                Object client = getClient.invoke(null);
                if (!(client instanceof Executor executor) || !queued.compareAndSet(false, true)) return;
                executor.execute(() -> {
                    try {
                        Object p = player.get(client), w = world.get(client), hit = target.get(client);
                        if (p == null || w == null || !blockHit.isInstance(hit) || screen.get(client) != null || overlay.invoke(client) != null) {
                            System.out.println("HMC_RENDERED_TARGET_V1 {\"ready\":false}");
                            return;
                        }
                        float pitch = (float) getPitch.invoke(p);
                        Object block = getBlock.invoke(getState.invoke(w, getPos.invoke(hit)));
                        String type = String.valueOf(registryId.invoke(blockRegistry, block));
                        if (!Float.isFinite(pitch) || pitch < -90 || pitch > 90 || !isFarmChest(type)) {
                            System.out.println("HMC_RENDERED_TARGET_V1 {\"ready\":false}");
                            return;
                        }
                        System.out.printf(Locale.ROOT,"HMC_RENDERED_TARGET_V1 {\"ready\":true,\"block\":\"%s\",\"pitch\":%.1f}%n",type,pitch);
                    } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) {
                        System.err.println("HMC_RENDERED_TARGET_UNAVAILABLE Client snapshot failed.");
                        timer.shutdown();
                    } finally { queued.set(false); }
                });
            } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) { timer.shutdown(); }
        }, 0, 1, TimeUnit.SECONDS);
    }

    static boolean isFarmChest(String type) {
        return "minecraft:chest".equals(type) || "minecraft:trapped_chest".equals(type);
    }
}
