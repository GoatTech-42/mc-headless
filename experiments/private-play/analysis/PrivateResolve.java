package fixture.resolve;
import net.fabricmc.loader.impl.discovery.ModCandidateImpl;
import net.fabricmc.loader.impl.discovery.ModResolver;
import java.lang.reflect.Method;
import net.fabricmc.api.EnvType;
import net.fabricmc.loader.impl.game.GameProvider;
import net.fabricmc.loader.impl.metadata.*;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;

/** Calls the exact Fabric loader resolver on public JAR metadata without loading mod code. */
public class PrivateResolve {
    static final EnvType ENV=EnvType.CLIENT;
    static final VersionOverrides V=new VersionOverrides();
    static final DependencyOverrides D=new DependencyOverrides(Path.of("./no-overrides-fixture"));
    static final List<ModCandidateImpl> all=new ArrayList<>();
    static final Map<String,Set<ModCandidateImpl>> envDisabled=new HashMap<>();
    static Object invoke(String name,Class<?>[] types,Object receiver,Object... args)throws Exception{
        Method m=ModCandidateImpl.class.getDeclaredMethod(name,types);m.setAccessible(true);return m.invoke(receiver,args);
    }
    static ModCandidateImpl scan(Path root, String path, byte[] bytes, long hash, List<String> parent)throws Exception{
        Map<String,byte[]> entries=new HashMap<>();
        try(ZipInputStream z=new ZipInputStream(new ByteArrayInputStream(bytes))){for(ZipEntry n;(n=z.getNextEntry())!=null;){if(n.getName().equals("fabric.mod.json")||n.getName().endsWith(".jar"))entries.put(n.getName(),z.readAllBytes());}}
        byte[] manifest=entries.get("fabric.mod.json"); if(manifest==null)return null;
        LoaderModMetadata m=ModMetadataParser.parseMetadata(new ByteArrayInputStream(manifest),path,parent,V,D,false);
        Collection<ModCandidateImpl> kids=new ArrayList<>();
        ModCandidateImpl candidate=parent.isEmpty()?(ModCandidateImpl)invoke("createPlain",new Class<?>[]{List.class,LoaderModMetadata.class,boolean.class,Collection.class},null,List.of(root),m,false,kids):(ModCandidateImpl)invoke("createNested",new Class<?>[]{String.class,long.class,LoaderModMetadata.class,boolean.class,Collection.class},null,path,hash,m,false,kids);
        if(!m.loadsInEnvironment(ENV)){envDisabled.computeIfAbsent(m.getId(),k->new HashSet<>()).add(candidate);return null;}
        List<String> parents=new ArrayList<>(parent);parents.add(path);
        for(NestedJarEntry entry:m.getJars()){
            String relative=entry.getFile();byte[] nested=entries.get(relative);
            if(nested==null)throw new IllegalStateException("declared nested jar missing: "+relative);
            CRC32 crc=new CRC32();crc.update(nested);long code=(crc.getValue()<<32)|nested.length;
            ModCandidateImpl c=scan(root,relative,nested,code,parents);
            if(c!=null){kids.add(c);invoke("addParent",new Class<?>[]{ModCandidateImpl.class},c,candidate);}
        }
        all.add(candidate);return candidate;
    }
    public static void main(String[] args)throws Exception{
        for(String[] p:new String[][]{{"java","21"},{"minecraft","1.21.11"},{"fabricloader","0.20.1"}}){
            all.add((ModCandidateImpl)invoke("createBuiltin",new Class<?>[]{GameProvider.BuiltinMod.class,VersionOverrides.class,DependencyOverrides.class},null,new GameProvider.BuiltinMod(List.of(Path.of("./builtin-"+p[0])),new BuiltinModMetadata.Builder(p[0],p[1]).setName(p[0]).build()),V,D));
        }
        for(String arg:args){Path p=Path.of(arg);ModCandidateImpl top=scan(p,p.getFileName().toString(),Files.readAllBytes(p),0,List.of());if(top!=null)System.out.printf("INPUT %s %s %s%n",top.getId(),top.getVersion().getFriendlyString(),p.getFileName());}
        for(ModCandidateImpl c:ModResolver.resolve(all,ENV,envDisabled)){
            if(c.isRoot()&&!c.isBuiltin())System.out.printf("RESOLVED %s %s %s%n",c.getId(),c.getVersion().getFriendlyString(),c.getOriginPaths());
        }
    }
}
