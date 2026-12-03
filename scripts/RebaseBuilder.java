import java.io.*;
import java.util.*;
import com.jpexs.decompiler.flash.SWF;
import com.jpexs.decompiler.flash.abc.ABC;
import com.jpexs.decompiler.flash.abc.types.MethodBody;
import com.jpexs.decompiler.flash.abc.avm2.instructions.AVM2Instruction;
import com.jpexs.decompiler.flash.tags.ABCContainerTag;

// Build-time only. Reapplies the existing reviewed hook operations to hooked
// game methods that upstream changed elsewhere in their bodies. Each operation
// keeps its original anchor checks and expected counts; any other body change
// fails the build. The shipped launcher never runs this.
//   java RebaseBuilder <augmented.swf> <output.swf> Class.method=count ...
public class RebaseBuilder {
 static final Map<String,String> OWNERS=Map.of("Entity","this","ActivePower","var_4","CombatState","var_3","ChatBubble","var_19","class_130","var_19");
 static int track(ABC abc,MethodBody body,String method)throws Exception{
  String[] methods={"Play","method_103","method_748","method_218"};int[] locals={11,6,6,5};
  int n=Arrays.asList(methods).indexOf(method);if(n<0)throw new Exception("No reviewed gain operation for "+method);
  int count=0;
  for(int i=body.getCode().code.size()-1;i>=0;i--){AVM2Instruction inst=body.getCode().code.get(i);
   if(inst.definition.instructionName.equals("setproperty")&&AudioPatchBuilder.name(abc,inst.operands[0]).equals("soundTransform")){
    AudioPatchBuilder.insertAfter(body,i+1,n==0?AudioPatchBuilder.call(abc,"Track",locals[n]):AudioPatchBuilder.call(abc,"TrackStream",1,locals[n]));count++;
   }
  }
  body.max_stack+=3;body.setModified();body.getCode().checkValidOffsets(body);return count;
 }
 static int tick(ABC abc,MethodBody tick){
  int count=0;
  for(int i=tick.getCode().code.size()-1;i>=0;i--)if(tick.getCode().code.get(i).definition.instructionName.equals("returnvoid")){tick.insertAll(i,AudioPatchBuilder.call(abc,"AfterTick"));count++;}
  List<AVM2Instruction> before=new ArrayList<>();
  before.add(AudioPatchBuilder.ins(0x60,abc.constants.getPublicQnameId("BlitzAudio",true)));
  before.add(AudioPatchBuilder.ins(0x46,abc.constants.getPublicQnameId("BeforeTick",true),0));
  before.add(AudioPatchBuilder.ins(0x11,1));
  before.add(AudioPatchBuilder.ins(0x47));
  tick.insertAll(0,before);before.get(2).operands[0]=1;
  tick.max_stack+=1;tick.setModified();tick.getCode().checkValidOffsets(tick);return count;
 }
 static int canvas(ABC abc,MethodBody body)throws Exception{
  byte[] code=body.getCodeBytes().clone();
  if(!Arrays.equals(Arrays.copyOfRange(code,4,21),HexFormat.of().parseHex("100b00009207d20805c20c6310920f6312")))throw new Exception("Canvas entry guard mismatch");
  ByteArrayOutputStream call=new ByteArrayOutputStream();
  for(AVM2Instruction i:new AVM2Instruction[]{AudioPatchBuilder.ins(0x63,18),AudioPatchBuilder.ins(0x60,abc.constants.getPublicQnameId("BlitzDisplay",true)),AudioPatchBuilder.ins(0xd0),AudioPatchBuilder.ins(0x4f,abc.constants.getPublicQnameId("PrepareFrame",true),1)})call.write(i.getBytes());
  if(call.size()>17)throw new Exception("Canvas entry call exceeds reviewed range");
  Arrays.fill(code,4,21,(byte)2);System.arraycopy(call.toByteArray(),0,code,4,call.size());
  body.setCodeBytes(code);body.getCode().checkValidOffsets(body);body.setCodeBytes(code);return 1;
 }
 public static void main(String[] args)throws Exception{
  SWF swf=new SWF(new FileInputStream(args[0]),false);int changed=0;
  for(ABCContainerTag tag:swf.getAbcList()){
   ABC abc=tag.getABC();if(abc.findBodyByClassAndName("Main","method_561")==null)continue;
   Map<Integer,byte[]> original=new HashMap<>();for(MethodBody b:abc.bodies)original.put(b.method_info,b.getCodeBytes().clone());
   Set<Integer> edited=new HashSet<>();
   for(int k=2;k<args.length;k++){
    String[] spec=args[k].split("=");String[] parts=spec[0].split(java.util.regex.Pattern.quote("."));int expected=Integer.parseInt(spec[1]);
    MethodBody body=abc.findBodyByClassAndName(parts[0],parts[1]);if(body==null)throw new Exception("Missing "+spec[0]);
    int count;
    if(spec[0].equals("Game.method_1946"))count=canvas(abc,body);
    else if(spec[0].equals("SoundManager.method_1017"))count=tick(abc,body);
    else if(parts[0].equals("SoundManager"))count=track(abc,body,parts[1]);
    else if(parts[0].equals("Room"))count=AudioPatchBuilder.wrap(abc,body,null,true);
    else if(OWNERS.containsKey(parts[0]))count=AudioPatchBuilder.wrap(abc,body,OWNERS.get(parts[0]),false);
    else throw new Exception("No reviewed rebase operation for "+spec[0]+"; review it manually");
    if(count!=expected)throw new Exception("Reviewed hook count changed: "+spec[0]+" "+count+" != "+expected);
    edited.add(body.method_info);System.out.println("Rebased "+spec[0]+" ("+count+")");
   }
   for(MethodBody b:abc.bodies)if(!edited.contains(b.method_info)&&!Arrays.equals(original.get(b.method_info),b.getCodeBytes()))throw new Exception("Unrelated method changed: "+b.method_info);
   ((com.jpexs.decompiler.flash.tags.Tag)tag).setModified(true);changed++;
  }
  if(changed!=1)throw new Exception("Expected unique main ABC");
  try(OutputStream out=new FileOutputStream(args[1])){swf.saveTo(out);}
 }
}
