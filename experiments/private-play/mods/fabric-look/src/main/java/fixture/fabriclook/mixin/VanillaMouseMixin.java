package fixture.fabriclook.mixin;
import fixture.fabriclook.FixtureLook;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(targets="net.minecraft.class_312",remap=false)
public abstract class VanillaMouseMixin {
    @Shadow(remap=false) private double field_1789;
    @Shadow(remap=false) private double field_1787;
    @Shadow(remap=false) private boolean field_1783;
    // MinecraftClient calls Mouse.tick once per client render. Vanilla still owns focus,
    // sensitivity, smoothing, invert axes, camera rules, and actually applying the motion.
    @Inject(method="method_55793()V",at=@At("HEAD"),remap=false,require=1)
    private void fixtureQueueVanillaMotion(CallbackInfo ci){
        FixtureLook.Motions m=FixtureLook.motionAtVanillaMouseUpdate(field_1783);
        if(m!=null){field_1789+=m.x();field_1787+=m.y();}
    }
}
