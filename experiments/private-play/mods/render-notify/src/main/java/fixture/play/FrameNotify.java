package fixture.play;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.LockSupport;

/** Optional experiment: the game render thread never waits on the capture worker. */
public final class FrameNotify {
    static final Path SOCKET=Path.of("/data/private-bridge/fixture-render-notify.sock");
    private static final AtomicReference<Stamp> latest=new AtomicReference<>();
    private static volatile Thread worker;
    private static volatile boolean connected;
    private static int prev=-1;
    private record Stamp(long ns,int id) {}
    static void start(){
        if(!Boolean.getBoolean("mch.fixture.render-notify"))return;
        worker=new Thread(FrameNotify::serve,"mch-fixture-swap-notify");worker.setDaemon(true);worker.start();
    }
    public static void afterSwap(){
        Thread t=worker;if(t==null||!connected)return;
        int id=RenderStamp.currentMarker();if(id==prev)return;prev=id;
        latest.set(new Stamp(System.nanoTime(),id));LockSupport.unpark(t);
    }
    private static void serve(){
        while(true){
            if(!Files.exists(SOCKET,java.nio.file.LinkOption.NOFOLLOW_LINKS)){LockSupport.parkNanos(100_000_000L);continue;}
            try(SocketChannel c=SocketChannel.open(StandardProtocolFamily.UNIX)){
                c.connect(UnixDomainSocketAddress.of(SOCKET));c.configureBlocking(false);connected=true;
                ByteBuffer out=ByteBuffer.allocate(16), ack=ByteBuffer.allocate(1);
                Stamp last=null;boolean inFlight=false;
                while(true){
                    if(inFlight){
                        ack.clear();int n=c.read(ack);
                        if(n<0)break;
                        if(n==0){LockSupport.parkNanos(1_000_000L);continue;}
                        if((ack.get(0)&255)!=0xa5)break;
                        inFlight=false;
                    }
                    Stamp q=latest.get();
                    if(q==null||q==last){LockSupport.parkNanos(100_000_000L);continue;}
                    out.clear();out.putInt(0x4d434846).putInt(q.id()).putLong(q.ns()).flip();
                    int n=c.write(out);
                    if(n==0){LockSupport.parkNanos(1_000_000L);continue;}
                    // Fixed records: if one is partially accepted, close rather than concatenating a new one.
                    if(n!=16)break;
                    last=q;inFlight=true;
                }
            }catch(java.io.IOException ignored){ }finally{connected=false;}
            LockSupport.parkNanos(100_000_000L);
        }
    }
}
