package fixture.play.mixin;
import fixture.play.FrameNotify;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(targets="net.minecraft.class_1041",remap=false)
public abstract class WindowSwapMixin {
    @Inject(method="method_15998(Lnet/minecraft/class_10219;)V",at=@At("RETURN"),remap=false,require=1)
    private void fixtureAfterComposedWindowSwap(CallbackInfo ci){FrameNotify.afterSwap();}
}
