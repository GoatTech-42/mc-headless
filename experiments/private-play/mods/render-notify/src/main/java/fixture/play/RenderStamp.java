package fixture.play;
import java.lang.reflect.Method;
import java.lang.reflect.Field;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.lang.reflect.Proxy;
import java.util.concurrent.atomic.AtomicInteger;
import net.fabricmc.api.ClientModInitializer;

/** Local benchmark marker. No networking, game state mutation, or auth. */
public final class RenderStamp implements ClientModInitializer {
    private static final AtomicInteger stamps = new AtomicInteger(0);
    static int currentMarker(){return stamps.get()&65535;}
    private Method fill, x, y, z, yaw, pitch, chunks, loaded, getAbilities, isPressed, getEntities, renderedEntities;
    private Field player, world, flying, options, renderer;
    private Field[] keys;
    private Object client;
    private float lastYaw=Float.NaN,lastPitch=Float.NaN;
    private int lastKeys=-1;
    private static final Path LOOK=Path.of("/data/private-bridge/latest-look-id");
    @Override public void onInitializeClient() {
        try {
            ClassLoader loader = RenderStamp.class.getClassLoader();
            Class<?> idType = Class.forName("net.minecraft.class_2960", false, loader);
            Class<?> drawType = Class.forName("net.minecraft.class_332", false, loader);
            Class<?> registry = Class.forName("net.fabricmc.fabric.api.client.rendering.v1.hud.HudElementRegistry", false, loader);
            Class<?> hud = Class.forName("net.fabricmc.fabric.api.client.rendering.v1.hud.HudElement", false, loader);
            Object key = idType.getMethod("method_60655", String.class, String.class).invoke(null, "mch_play_fixture", "render_stamp");
            fill = drawType.getMethod("method_25294", int.class, int.class, int.class, int.class, int.class);
            Class<?> entity=Class.forName("net.minecraft.class_1297",false,loader), mc=Class.forName("net.minecraft.class_310",false,loader);
            Class<?> w=Class.forName("net.minecraft.class_638",false,loader),cm=Class.forName("net.minecraft.class_2802",false,loader);
            Class<?> pe=Class.forName("net.minecraft.class_1657",false,loader), ab=Class.forName("net.minecraft.class_1656",false,loader);
            Class<?> ko=Class.forName("net.minecraft.class_315",false,loader),kb=Class.forName("net.minecraft.class_304",false,loader);
            client=mc.getMethod("method_1551").invoke(null);player=mc.getField("field_1724");world=mc.getField("field_1687");options=mc.getField("field_1690");
            String[] kn={"field_1894","field_1881","field_1913","field_1849","field_1903","field_1867","field_1886","field_1904"};keys=new Field[kn.length];for(int k=0;k<kn.length;k++)keys[k]=ko.getField(kn[k]);isPressed=kb.getMethod("method_1434");
            x=entity.getMethod("method_23317");y=entity.getMethod("method_23318");z=entity.getMethod("method_23321");yaw=entity.getMethod("method_36454");pitch=entity.getMethod("method_36455");
            chunks=w.getMethod("method_2935");loaded=cm.getMethod("method_14151");getEntities=w.getMethod("method_18112");getAbilities=pe.getMethod("method_31549");flying=ab.getField("field_7479");
            renderer=mc.getField("field_1769");renderedEntities=Class.forName("net.minecraft.class_761",false,loader).getMethod("method_3272");
            Object element = Proxy.newProxyInstance(loader, new Class<?>[]{hud}, (self, method, args) -> {
                if (method.getDeclaringClass() == Object.class) {
                    if (method.getName().equals("hashCode")) return System.identityHashCode(self);
                    if (method.getName().equals("equals")) return self == args[0];
                    return "MchPrivateRenderStamp";
                }
                if (!method.getName().equals("render") || args.length != 2) throw new IllegalStateException("Unexpected HUD callback");
                draw(args[0]); return null;
            });
            registry.getMethod("addLast", idType, hud).invoke(null, key, element);
            System.out.println("MCH_PRIVATE_RENDER_STAMP_REGISTERED");
            FrameNotify.start();
        } catch (ReflectiveOperationException e) { throw new IllegalStateException("Fixture marker binding did not match MC 1.21.11", e); }
    }
    private void draw(Object draw) throws ReflectiveOperationException {
        int binary = stamps.incrementAndGet() & 65535;
        Object p=player.get(client),w=world.get(client);long renderAt=System.nanoTime();
        if(p!=null&&w!=null){
            float a=(Float)yaw.invoke(p),b=(Float)pitch.invoke(p);boolean turning=a!=lastYaw||b!=lastPitch;
            Object o=options.get(client);int kbits=0;for(int k=0;k<keys.length;k++)if((Boolean)isPressed.invoke(keys[k].get(o)))kbits|=1<<k;
            if(turning||binary%30==0||kbits!=lastKeys){
                String action="-";if(turning){try{action=Files.readString(LOOK).trim();}catch(java.io.IOException ignored){}}
                if(!action.matches("[0-9]{1,8}"))action="-";
                int loadedEntities=-1;if(binary%30==0){loadedEntities=0;for(Object ignored:(Iterable<?>)getEntities.invoke(w))loadedEntities++;System.out.println("MCH_RENDERED_ENTITIES "+renderAt+" "+renderedEntities.invoke(renderer.get(client)));}
                System.out.printf(Locale.ROOT,"MCH_FRAME %d %d %s %.3f %.3f %.3f %.3f %.3f %d %d %d %b%n",renderAt,binary,action,x.invoke(p),y.invoke(p),z.invoke(p),a,b,loaded.invoke(chunks.invoke(w)),loadedEntities,kbits,flying.getBoolean(getAbilities.invoke(p)));
            }
            lastYaw=a;lastPitch=b;lastKeys=kbits;
        }
        int gray = binary ^ (binary >>> 1);
        int check = (gray ^ (gray >>> 4) ^ (gray >>> 8) ^ (gray >>> 12)) & 15;
        int white = 0xffffffff, black = 0xff000000;
        fill.invoke(draw, 3, 3, 101, 10, black);
        for (int i = 0; i < 24; i++) {
            boolean bit = i < 4 ? (i & 1) == 0 : i < 20 ? ((gray >>> (i - 4)) & 1) != 0 : ((check >>> (i - 20)) & 1) != 0;
            int x = 4 + 4*i;
            fill.invoke(draw, x, 4, x+4, 9, bit ? white : black);
        }
    }
}
