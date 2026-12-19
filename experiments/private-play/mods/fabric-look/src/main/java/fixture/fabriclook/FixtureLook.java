package fixture.fabriclook;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.ByteArrayOutputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import net.fabricmc.api.ClientModInitializer;

/** Dedicated local game-path experiment, no production use. */
public final class FixtureLook implements ClientModInitializer {
    private static final Path ROOT=Path.of("/data/private-bridge"), SOCK=ROOT.resolve("fixture-fabric-look.sock");
    private static final long LEASE=250_000_000L;
    private static Method unpress, focus;
    private static Object client;
    private static Field screen, player;
    private static String epoch;
    private static SocketChannel active;
    private static long deadline, lastSeq=-1, low, high;
    private static int x,y,count;
    private static boolean pendingNeutral;
    public record Motions(int x,int y,long first,long last,int count) {}

    @Override public void onInitializeClient(){
        try{
            if(!"mc-headless-private-play-v1".equals(Files.readString(Path.of("/data/MCH_LATENCY_FIXTURE")).trim())||
                !ROOT.equals(ROOT.toRealPath(LinkOption.NOFOLLOW_LINKS))||
                !PosixFilePermissions.toString(Files.getPosixFilePermissions(ROOT,LinkOption.NOFOLLOW_LINKS)).equals("rwx------")||
                Files.exists(SOCK,LinkOption.NOFOLLOW_LINKS))throw new IllegalStateException("Private fixture root failed");
            ClassLoader l=FixtureLook.class.getClassLoader();Class<?> c=Class.forName("net.minecraft.class_310",false,l),k=Class.forName("net.minecraft.class_304",false,l);
            client=c.getMethod("method_1551").invoke(null); screen=c.getField("field_1755");player=c.getField("field_1724");focus=c.getMethod("method_1569");unpress=k.getMethod("method_1437");
            ServerSocketChannel server=ServerSocketChannel.open(StandardProtocolFamily.UNIX);
            server.bind(UnixDomainSocketAddress.of(SOCK));Files.setPosixFilePermissions(SOCK,PosixFilePermissions.fromString("rw-------"));
            Runtime.getRuntime().addShutdownHook(new Thread(()->{try{server.close();Files.deleteIfExists(SOCK);}catch(java.io.IOException ignored){}},"fixture-look-cleanup"));
            Thread reader=new Thread(()->serve(server),"fixture-look-reader");reader.setDaemon(true);reader.start();
            ScheduledExecutorService expiry=Executors.newSingleThreadScheduledExecutor(f->{Thread z=new Thread(f,"fixture-look-expiry");z.setDaemon(true);return z;});
            expiry.scheduleAtFixedRate(FixtureLook::expire,10,10,TimeUnit.MILLISECONDS);
            System.out.println("MCH_FABRIC_LOOK_FIXTURE_READY");
        }catch(Exception ex){throw new IllegalStateException("Fixture Fabric look failed to start",ex);}
    }
    private static void serve(ServerSocketChannel server){
        while(server.isOpen())try(SocketChannel sock=server.accept()){
            ByteBuffer b=ByteBuffer.allocate(512);ByteArrayOutputStream line=new ByteArrayOutputStream(256);
            while(sock.read(b)>=0){b.flip();while(b.hasRemaining()){
                int n=b.get()&255;
                if(n==10){if(!command(sock,line.toString(StandardCharsets.US_ASCII)))throw new IllegalArgumentException("private lease rejected");line.reset();}
                else {if(n<32||n>126||line.size()>=255)throw new IllegalArgumentException("private lease bad record");line.write(n);}
            }b.clear();}
        }catch(Exception ignored){ }finally{synchronized(FixtureLook.class){if(epoch!=null)disarm("disconnect");}}
    }
    private static synchronized boolean command(SocketChannel sock,String line){
        final long n=System.nanoTime();JsonObject o=JsonParser.parseString(line).getAsJsonObject();
        String t=o.get("t").getAsString(),g=o.get("g").getAsString();long s=o.get("s").getAsLong();
        if(!g.matches("[a-f0-9]{32}")||s<0)return false;
        if(t.equals("open")){
            if(epoch!=null||s!=0||pendingNeutral)return false;
            epoch=g;active=sock;lastSeq=0;deadline=n+LEASE;System.out.println("MCH_FABRIC_ARMED "+n);return true;
        }
        if(epoch==null||active!=sock||!epoch.equals(g)||s<=lastSeq||n>=deadline){if(epoch!=null)disarm("expired_or_invalid");return false;}
        lastSeq=s;deadline=n+LEASE;
        if(t.equals("ping"))return true;
        if(t.equals("clear")){disarm("explicit_clear");return false;}
        if(!t.equals("look"))return false;
        int dx=o.get("x").getAsInt(),dy=o.get("y").getAsInt();long id=o.get("action").getAsLong();
        if(dx< -100 || dx>100 || dy< -100 || dy>100 ||id<=0||id>99999999||count>=32)return false;
        x+=dx;y+=dy;if(count==0)low=id;high=id;count++;
        System.out.println("MCH_FABRIC_LOOK_RX "+n+" "+id+" "+s);
        return true;
    }
    private static synchronized void expire(){if(epoch!=null&&System.nanoTime()>=deadline)disarm("independent_lease_timeout");}
    private static void disarm(String why){
        if(epoch==null)return;
        epoch=null;x=0;y=0;count=0;deadline=0;pendingNeutral=true;
        SocketChannel old=active;active=null;
        if(old!=null)try{old.close();}catch(java.io.IOException ignored){}
        System.out.println("MCH_FABRIC_DISARM "+System.nanoTime()+" "+why);
    }
    private static void neutralOnGameThread(){
        if(!pendingNeutral)return;
        try{unpress.invoke(null);pendingNeutral=false;System.out.println("MCH_FABRIC_NEUTRAL_APPLIED "+System.nanoTime());}
        catch(ReflectiveOperationException e){throw new IllegalStateException("fixture key neutralization failed",e);}
    }
    public static synchronized Motions motionAtVanillaMouseUpdate(boolean cursorLocked){
        if(unpress==null)return null;
        if(epoch!=null)try{if(!cursorLocked||player.get(client)==null||screen.get(client)!=null||!(Boolean)focus.invoke(client))disarm("inactive_game_input");}
        catch(ReflectiveOperationException e){disarm("bad_game_input_state");}
        neutralOnGameThread();
        if(epoch==null||count==0)return null;
        if(System.nanoTime()>=deadline){disarm("expired_during_frame");neutralOnGameThread();return null;}
        Motions m=new Motions(x,y,low,high,count);x=0;y=0;count=0;
        System.out.println("MCH_FABRIC_LOOK_CONSUME "+System.nanoTime()+" "+m.first()+" "+m.last()+" "+m.count());
        return m;
    }
}
