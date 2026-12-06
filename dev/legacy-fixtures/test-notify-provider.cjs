'use strict';
// Offline only. Compile ONE production class against the unmodified bundled old android.jar,
// then run that same bytecode with local Android doubles. No APK, network, adb or UI.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = __dirname, work = fs.mkdtempSync(path.join(os.tmpdir(), 'qfp-notify-ut-'));
const jar = path.join(root, 'pc-build/libs/android.jar'), prod = path.join(work, 'prod'), mock = path.join(work, 'mock');
const jvm = ['-Xms8m', '-Xmx48m', '-XX:+UseSerialGC', '-XX:ActiveProcessorCount=1', '-XX:TieredStopAtLevel=1', '-XX:-UsePerfData'];
const src = [];
function put(name, body) {
  const file = path.join(work, 'src', name.replace(/\./g, '/')+'.java');
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, 'package '+name.slice(0, name.lastIndexOf('.'))+';\n'+body+'\n'); src.push(file); return file;
}
function run(cmd, args) {
  let bin=cmd, argv=[...(cmd==='javac'? jvm.map(x=>'-J'+x) : jvm), ...args];
  if (process.platform==='linux') {
    const m=/^Cpus_allowed_list:\s*(\d+)/m.exec(fs.readFileSync('/proc/self/status','utf8'));
    if (!m) throw Error('Cannot select one allowed CPU');
    bin='taskset'; argv=['-c',m[1],cmd,...argv];
  }
  const r=spawnSync(bin, argv, {cwd:work, stdio:'inherit', timeout:45000});
  if (r.error) throw r.error; if (r.status!==0) throw Error(cmd+' failed: '+(r.signal || r.status));
}
try {
  fs.mkdirSync(prod); fs.mkdirSync(mock);
  const jc=['--release','11','-proc:none','-encoding','UTF-8'];
  run('javac',[...jc,'-classpath',jar,'-d',prod,path.join(root,'release/DoneProvider.java')]);
  console.log('PASS release/DoneProvider.java: javac --release 11, bundled old android.jar only');
  put('android.os.Process',`public class Process { public static int myUid(){return 10321;} public static int myPid(){return 415;} }`);
  put('android.os.IBinder',`public interface IBinder {
    int INTERFACE_TRANSACTION=0x5f4e5446, FLAG_ONEWAY=1;
    String getInterfaceDescriptor() throws RemoteException;
    boolean transact(int code,Parcel in,Parcel out,int flags) throws RemoteException;
  }`);
  // Byte-counted, aligned primitive bodies. Native token headers and the Binder driver are not emulated.
  put('android.os.Parcel',`import java.nio.*; public final class Parcel {
    private final ByteBuffer b=ByteBuffer.allocate(4096).order(ByteOrder.LITTLE_ENDIAN);
    private int size; public int bodyReads; public boolean fd; private boolean afterToken;
    void rewindForTest(){b.position(0);afterToken=false;} private void wrote(){size=Math.max(b.position(),size);}
    public int dataAvail(){return size-b.position();} public boolean hasFileDescriptors(){return fd;}
    public void writeInt(int x){b.putInt(x);wrote();} public int readInt(){return dataAvail()<4?0:b.getInt();}
    public void writeLong(long x){b.putLong(x);wrote();} public long readLong(){if(afterToken)bodyReads++;return dataAvail()<8?0:b.getLong();}
    public void writeString(String s){if(s==null){writeInt(-1);return;} writeInt(s.length());
      for(int i=0;i<s.length();i++)b.putChar(s.charAt(i));b.putChar((char)0);while((b.position()&3)!=0)b.put((byte)0);wrote();}
    public String readString(){if(afterToken)bodyReads++;if(dataAvail()<4)return null;int n=readInt();long bytes=(2L*(n+1L)+3)&~3L;
      if(n<0||bytes>dataAvail())return null;int end=b.position()+(int)bytes;char[] s=new char[n];for(int i=0;i<n;i++)s[i]=b.getChar();
      char nul=b.getChar();b.position(end);return nul==0?new String(s):null;}
    public void writeInterfaceToken(String s){writeString(s);} public void enforceInterface(String s){
      if(!s.equals(readString()))throw new SecurityException("descriptor");afterToken=true;}
    public void writeNoException(){writeInt(0);} public void readException(){if(dataAvail()<4||readInt()!=0)throw new AssertionError("bad exception header");}
  }`);
  put('android.os.Binder',`public class Binder implements IBinder {
    private String descriptor; public void attachInterface(IInterface owner,String d){descriptor=d;}
    public String getInterfaceDescriptor(){return descriptor;}
    protected boolean onTransact(int code,Parcel in,Parcel out,int flags) throws RemoteException {return false;}
    public final boolean transact(int code,Parcel in,Parcel out,int flags) throws RemoteException {
      if(in!=null)in.rewindForTest();try{return onTransact(code,in,out,flags);}finally{if(out!=null)out.rewindForTest();}}
    private static final ThreadLocal<Integer> uid=ThreadLocal.withInitial(()->Process.myUid());
    private static final ThreadLocal<Integer> clears=ThreadLocal.withInitial(()->0);
    public static int scopes(){return clears.get();}
    public static int getCallingUid(){return uid.get();} public static void caller(int x){uid.set(x);}
    public static long clearCallingIdentity(){long x=uid.get(); clears.set(scopes()+1); caller(Process.myUid()); return x;}
    public static void restoreCallingIdentity(long x){caller((int)x);}
    public static void module(){if(getCallingUid()!=Process.myUid())throw new AssertionError("framework called under caller identity");}
  }`);
  put('android.os.Build',`public class Build { public static class VERSION { public static int SDK_INT=33; } }`);
  const putBundle = api => put('android.os.Bundle',`public class Bundle {
    ${api?'public void putBinder(String k,IBinder v){m.put(k,v);}':''}
    public IBinder getBinder(String k){return (IBinder)m.get(k);}
    public final java.util.Map<String,Object> m=new java.util.HashMap<>(); public boolean fd,malformed;
    public void setClassLoader(ClassLoader l){if(l!=null)throw new AssertionError();}
    public boolean hasFileDescriptors(){return fd;} public int size(){if(malformed)throw new IllegalStateException();return m.size();}
    public boolean isEmpty(){return m.isEmpty();} public boolean containsKey(String k){return m.containsKey(k);}
    public Object get(String k){return m.get(k);} public String getString(String k){return (String)m.get(k);}
    public boolean getBoolean(String k){return (Boolean)m.get(k);} public int getInt(String k){return (Integer)m.get(k);}
    public void putString(String k,String v){m.put(k,v);} public void putBoolean(String k,boolean v){m.put(k,v);}
    public void putInt(String k,int v){m.put(k,v);} public void putLong(String k,long v){m.put(k,v);}
  }`);
  putBundle(true);
  put('android.content.pm.ApplicationInfo',`public class ApplicationInfo { public int uid; }`);
  // Real implementations need not be public. Reflect on the public PM type, in the browser -> module direction.
  const putPM = api => put('android.content.pm.PackageManager',`public class PackageManager {
    public int quark=10543, queries, appLookups; public boolean visible=true, hostCanQuery=false, denyQuery=false;
    public static class NameNotFoundException extends Exception {}
    public ApplicationInfo getApplicationInfo(String p,int flags) throws NameNotFoundException {
      android.os.Binder.module(); appLookups++; if(!"com.quark.browser".equals(p)||flags!=0)throw new AssertionError();
      if(!visible)throw new NameNotFoundException(); ApplicationInfo a=new ApplicationInfo(); a.uid=quark; return a;
    }
    public static PackageManager instance(){return new Impl();}
    private static final class Impl extends PackageManager {
      ${api?'@Override public boolean canPackageQuery(String s,String t) throws NameNotFoundException {return super.canPackageQuery(s,t);}':''}
    }
    ${api?`public boolean canPackageQuery(String source,String target) throws NameNotFoundException {
      android.os.Binder.module(); queries++;
      if(android.os.Build.VERSION.SDK_INT<33||!"com.quark.browser".equals(source)||!"io.eta.quarkfarm".equals(target))throw new AssertionError("wrong visibility query");
      if(!visible)throw new NameNotFoundException(); if(denyQuery)throw new SecurityException(); return hostCanQuery;
    }`:''}
  }`);
  putPM(true);
  put('android.net.Uri',`public class Uri { private final String text; private Uri(String s){text=s;}
    public static Uri parse(String s){return new Uri(s);} public String toString(){return text;} }`);
  put('android.content.ComponentName',`public final class ComponentName {
    private final String pkg,cls; public ComponentName(String p,String c){pkg=p;cls=c;}
    public String getPackageName(){return pkg;} public String getClassName(){return cls;}
  }`);
  put('android.content.Intent',`public class Intent {
    public static final String ACTION_BOOT_COMPLETED="android.intent.action.BOOT_COMPLETED", ACTION_MY_PACKAGE_REPLACED="android.intent.action.MY_PACKAGE_REPLACED";
    public static final int FLAG_GRANT_READ_URI_PERMISSION=1; private final String action; private ComponentName component;
    public Intent setComponent(ComponentName x){component=x;return this;} public ComponentName getComponent(){return component;}
    public Intent setPackage(String x){pkg=x;return this;} private String pkg; public String getPackage(){return pkg;}
    public Intent(String s){action=s;} public String getAction(){return action;}
    public android.os.Bundle getExtras(){throw new AssertionError("receiver read extras");}
    public android.net.Uri getData(){throw new AssertionError("receiver read data");}
  }`);
  put('android.content.BroadcastReceiver',`public abstract class BroadcastReceiver {
    public boolean ordered; public int writes,resultCode; public String resultData; public android.os.Bundle resultExtras;
    public abstract void onReceive(Context c,Intent i); public final boolean isOrderedBroadcast(){return ordered;}
    public final void setResult(int code,String data,android.os.Bundle b){if(!ordered)throw new AssertionError("unordered result");
      writes++;resultCode=code;resultData=data;resultExtras=b;}
    public final android.os.Bundle getResultExtras(boolean make){throw new AssertionError("read incoming result");}
  }`);
  put('android.content.Context',`import android.os.Binder; import android.app.NotificationManager; import android.content.pm.PackageManager;
    public class Context {
      public final java.io.File dir; public final PackageManager pm=PackageManager.instance(); public final NotificationManager nm=new NotificationManager();
      public boolean granted=true, managerPresent=true; public int grants,services,dirReads; public String grantMode="effective";
      public Context(java.io.File d){dir=d;} public Context getApplicationContext(){Binder.module();return this;}
      public String getPackageName(){Binder.module();return "io.eta.quarkfarm";}
      public PackageManager getPackageManager(){Binder.module();return pm;}
      public void grantUriPermission(String to,android.net.Uri uri,int flags){
        Binder.module(); if(!"com.quark.browser".equals(to)||!"content://io.eta.quarkfarm.autodone/visibility".equals(uri.toString())||flags!=1)throw new AssertionError("non-exact grant");
        grants++; if(!pm.visible||"throw".equals(grantMode))throw new SecurityException();
        if("discard".equals(grantMode))return; pm.hostCanQuery=true;
        if("repair-query".equals(grantMode))pm.denyQuery=false;
        if("break-query".equals(grantMode))pm.denyQuery=true;
        if("throw-after".equals(grantMode))throw new SecurityException();
      }
      public Object getSystemService(String key){Binder.module();if(!"notification".equals(key))throw new AssertionError();services++;return managerPresent?nm:null;}
      public java.io.File getNoBackupFilesDir(){Binder.module();dirReads++;return dir;}
      public int checkPermission(String p,int pid,int uid){Binder.module();if(!"android.permission.POST_NOTIFICATIONS".equals(p)||pid!=415||uid!=10321)throw new AssertionError();return granted?0:-1;}
  }`);
  put('android.content.ContentProvider',`public abstract class ContentProvider {
    private Context c; public void attachForTest(Context x){c=x;} public Context getContext(){return c;}
    public String getCallingPackage(){throw new AssertionError("do not trust a package string");}
  }`);
  put('android.media.AudioAttributes','public class AudioAttributes {}');
  put('android.app.NotificationChannel',`public class NotificationChannel {
    public String id; public int level; public boolean muted, vibrates=true;
    public NotificationChannel(String id,CharSequence label,int level){this.id=id;this.level=level;}
    public void setSound(android.net.Uri u,android.media.AudioAttributes a){muted=u==null;}
    public void enableVibration(boolean b){vibrates=b;} public int getImportance(){return level;}
  }`);
  put('android.app.Notification',`import android.os.Bundle; import android.content.Context;
    public class Notification {
      public Bundle extras=new Bundle(); public String owner,channel,title,body,group; public int icon,defaults=-1,priority=10,alert=-1;
      public long timeout; public boolean mute,vibrationOff,once;
      public static class Builder {
        private final Notification n=new Notification();
        public Builder(Context c){n.owner=c.getPackageName();} public Builder(Context c,String ch){this(c);n.channel=ch;}
        public Builder setSmallIcon(int x){n.icon=x;return this;} public Builder setContentTitle(CharSequence x){n.title=x.toString();return this;}
        public Builder setContentText(CharSequence x){n.body=x.toString();return this;} public Builder setPriority(int x){n.priority=x;return this;}
        public Builder setDefaults(int x){n.defaults=x;return this;} public Builder setSound(android.net.Uri u){n.mute=u==null;return this;}
        public Builder setVibrate(long[] p){n.vibrationOff=p==null;return this;} public Builder setOnlyAlertOnce(boolean x){n.once=x;return this;}
        public Builder setTimeoutAfter(long l){n.timeout=l;return this;} public Builder setGroup(String g){n.group=g;return this;}
        public Builder setGroupAlertBehavior(int b){n.alert=b;return this;} public Builder addExtras(Bundle e){n.extras.m.putAll(e.m);return this;}
        public Notification build(){if(android.os.Build.VERSION.SDK_INT>=26 && n.channel==null)throw new AssertionError("missing channel");return n;}
      }
    }`);
  put('android.service.notification.StatusBarNotification',`public class StatusBarNotification {
    public final String tag; public final int id; public final android.app.Notification n;
    public StatusBarNotification(String t,int i,android.app.Notification n){tag=t;id=i;this.n=n;}
    public String getPackageName(){return n.owner;} public String getTag(){return tag;} public int getId(){return id;}
    public android.app.Notification getNotification(){return n;}
  }`);
  put('android.app.NotificationManager',`import android.os.Binder; import android.service.notification.StatusBarNotification; import java.util.*;
    public class NotificationManager {
      public NotificationChannel ch; public int creates,calls,cancels; public boolean enabled=true,discardCreate;
      public String mode="live"; public Runnable once; public final Map<Integer,StatusBarNotification> live=new HashMap<>(), queue=new HashMap<>();
      public boolean areNotificationsEnabled(){Binder.module();return enabled;}
      public NotificationChannel getNotificationChannel(String k){Binder.module();if(!"qfp_auto_done_v1".equals(k))throw new AssertionError();return ch;}
      public void createNotificationChannel(NotificationChannel c){Binder.module();if(ch!=null||!"qfp_auto_done_v1".equals(c.id))throw new AssertionError();creates++;if(!discardCreate)ch=c;}
      public void notify(String tag,int id,Notification n){Binder.module(); calls++; if(once!=null){Runnable r=once;once=null;r.run();}
        if(!"io.eta.quarkfarm".equals(n.owner))throw new AssertionError();
        if("deny".equals(mode))throw new SecurityException();
        if("deny-race".equals(mode)){enabled=false;throw new SecurityException();}
        if("disable-return".equals(mode)){enabled=false;return;} if("drop".equals(mode))return;
        if("probe-fail".equals(mode)&&id==17202)throw new IllegalStateException();
        StatusBarNotification s=new StatusBarNotification(tag,id,n);
        ("queue".equals(mode)?queue:live).put(id,s); if("throw-after".equals(mode))throw new IllegalStateException();
      }
      public void cancel(String tag,int id){Binder.module();if(!"qfp.probe".equals(tag)||(id!=17201&&id!=17202))throw new AssertionError("wrong cancel");cancels++;live.remove(id);}
      public StatusBarNotification[] getActiveNotifications(){Binder.module();return live.values().toArray(new StatusBarNotification[0]);}
    }`);
  put('io.eta.quarkfarm.ProviderCheck',String.raw`import android.os.*; import android.app.*; import android.content.*;
import android.service.notification.StatusBarNotification; import java.io.*; import java.nio.file.*; import java.util.*;
import java.util.concurrent.*;
public class ProviderCheck {
  static final int Q=10543, SELF=10321; static final String M="io.eta.quarkfarm", CH="qfp_auto_done_v1";
  static final long DAY=86400000L; static Context c; static NotificationManager nm; static DoneProvider p;
  static void check(boolean v,String why){if(!v)throw new AssertionError(why);}
  static void eq(Object a,Object b){if(!Objects.equals(a,b))throw new AssertionError("expected "+b+", got "+a);}
  static void use(Context x){c=x;nm=c.nm;p=new DoneProvider();p.attachForTest(c);check(p.onCreate(),"provider init");}
  static Bundle call(int uid,String m,String a,Bundle b){Binder.caller(uid);try{return p.call(m,a,b);}finally{eq(Binder.getCallingUid(),uid);Binder.caller(SELF);}}
  static void expect(Bundle b,String code,boolean ok,boolean ack){eq(b.getString("code"),code);eq(b.getBoolean("ok"),ok);eq(b.getBoolean("ack"),ack);}
  static void no(Bundle b,String code){expect(b,code,false,false);} static void yes(Bundle b,String code){expect(b,code,true,true);}
  static void diag(Bundle b,String code){expect(b,code,true,false);}
  static String id(long start,int n){return String.format(Locale.US,"%012x%012x",start,n);}
  static Bundle data(Object id,Object ms){Bundle b=new Bundle();b.m.put("runId",id);b.m.put("elapsedMs",ms);return b;}
  static Bundle finish(String flow,String id,long ms){return call(Q,"finish",flow,data(id,ms));}
  static Bundle method(int uid,String m){return call(uid,m,null,null);} static StatusBarNotification note(int id){return nm.live.get(id);}
  static void unsupported(Runnable r){try{r.run();throw new AssertionError("CRUD succeeded");}catch(UnsupportedOperationException ok){}}
  static void control(long now){
    String r=id(now,1); Bundle b=data(r,0L); int wrongUser=100000+Q;
    for(int u:new int[]{Q,SELF,0,2000}){Bundle s=method(u,"status");diag(s,"ready");eq(s.getString("packageName"),M);eq(s.getString("channelId"),CH);
      for(String k:new String[]{"enabled","permissionGranted","managerEnabled","channelRequired","channelExists","channelEnabled"})check(s.getBoolean(k),k);eq(s.getInt("channelImportance"),2);}
    eq(nm.calls,0);eq(nm.creates,1);check(nm.ch.muted&&!nm.ch.vibrates,"channel must start quiet");
    for(int u:new int[]{0,2000,wrongUser,1000})no(call(u,"finish","farm",b),"denied");
    for(int u:new int[]{Q,SELF,wrongUser})for(String m:new String[]{"probe","clearProbe"})no(method(u,m),"denied");
    no(method(wrongUser,"status"),"denied"); c.pm.visible=false;no(method(Q,"status"),"denied");diag(method(SELF,"status"),"ready");c.pm.visible=true;
    c.pm.quark=Q+3;no(method(Q,"status"),"denied");diag(method(Q+3,"status"),"ready");c.pm.quark=Q;
    for(String m:new String[]{"status","probe","clearProbe"}){no(call(0,m,"farm",null),"bad_args");no(call(0,m,null,b),"bad_args");}
    no(method(SELF,"arbitrary"),"unsupported");no(call(Q,"finish","other",b),"bad_args");no(call(Q,"finish","farm",null),"bad_args");
    for(Object x:new Object[]{null,0,r+"0",r.substring(1),"A"+r.substring(1),"ａ"+r.substring(1),r.substring(0,23)+"/"})no(call(Q,"finish","farm",data(x,0L)),"bad_args");
    for(Object x:new Object[]{null,0,"0",0.0,-1L,DAY+1,Long.MAX_VALUE})no(call(Q,"finish","farm",data(r,x)),"bad_args");
    Bundle extra=data(r,0L);extra.putString("title","spoof");no(call(Q,"finish","farm",extra),"bad_args");extra.m.remove("elapsedMs");no(call(Q,"finish","farm",extra),"bad_args");
    extra=data(r,0L);extra.fd=true;no(call(Q,"finish","farm",extra),"bad_args");extra.fd=false;extra.malformed=true;no(call(Q,"finish","farm",extra),"bad_args");
    no(call(wrongUser,"finish","farm",new Bundle(){public int size(){throw new AssertionError("unauthorized input parsed");}}),"denied");
    for(long t:new long[]{now-130000,now+130000})no(finish("farm",id(t,1),0),"out_of_window");
    for(long x:new long[]{0,DAY}){for(long d:new long[]{-120000,0,120000})check(DoneProvider.inWindow(now,x,now+x+d),"inclusive skew");
      for(long d:new long[]{-120001,120001})check(!DoneProvider.inWindow(now,x,now+x+d),"outside skew");}
    unsupported(()->p.query(null,null,null,null,null));unsupported(()->p.getType(null));unsupported(()->p.insert(null,null));
    unsupported(()->p.delete(null,null,null));unsupported(()->p.update(null,null,null,null));unsupported(()->p.bulkInsert(null,null));unsupported(()->p.applyBatch(new ArrayList<>()));
    c.granted=false;Bundle s=method(0,"status");diag(s,"permission_denied");check(!s.getBoolean("enabled")&&!s.getBoolean("permissionGranted"),"permission state");
    no(finish("farm",r,0),"permission_denied");no(method(2000,"probe"),"permission_denied");c.granted=true;
    nm.enabled=false;s=method(Q,"status");diag(s,"manager_disabled");check(!s.getBoolean("managerEnabled"),"manager state");no(finish("farm",r,0),"manager_disabled");nm.enabled=true;
    nm.ch.level=0;s=method(2000,"status");diag(s,"channel_disabled");eq(s.getInt("channelImportance"),0);check(!s.getBoolean("channelEnabled"),"channel state");
    no(finish("farm",r,0),"channel_disabled");no(method(0,"probe"),"channel_disabled");eq(nm.creates,1);nm.ch.level=2;eq(nm.calls,0);
    System.out.println("PASS UID/current-user/identity, closed schema and CRUD, permission/manager/channel gates, exact clock boundaries");
  }
  static void shape(int ident,String tag,String title,String text){StatusBarNotification s=note(ident);eq(s.getId(),ident);eq(s.getTag(),tag);eq(s.getPackageName(),M);
    Notification n=s.n;eq(n.title,title);eq(n.body,text);eq(n.channel,CH);check(n.icon!=0&&n.once&&n.defaults==0&&n.mute&&n.vibrationOff&&n.priority<0,"quiet builder");}
  static void messages(long now){String a=id(now,1),b=id(now,2);
    yes(finish("farm",a,0),"posted");shape(17101,"qfp.full","芭芭农场任务已完成","耗时：00:00:00");eq(note(17101).n.extras.size(),1);
    String proof=note(17101).n.extras.getString(M+".receipt");UUID.fromString(proof);check(!proof.contains(a),"no source runId in notification");
    nm.live.remove(17101); for(int i=0;i<4;i++)yes(finish("farm",a,0),"duplicate");eq(nm.calls,1);
    yes(call(SELF,"finish","welfare",data(a,0L)),"posted");shape(17102,"qfp.full","福利中心任务已完成","耗时：00:00:00");
    yes(finish("farm",b,0),"posted");yes(finish("farm",a,0),"duplicate");no(finish("farm",a,1),"elapsed_conflict");eq(nm.calls,3);
    check(!proof.equals(note(17101).n.extras.getString(M+".receipt")),"distinct run receipt");
    yes(finish("farm",id(now-DAY,10),DAY),"posted");eq(note(17101).n.body,"耗时：24:00:00");
    yes(finish("welfare",id(now-3723999L,11),3723999L),"posted");eq(note(17102).n.body,"耗时：01:02:03");
    int before=nm.calls; Bundle bprobe=method(2000,"probe");diag(bprobe,"probe_submitted");eq(bprobe.getInt("count"),2);eq(nm.calls,before+2);
    shape(17201,"qfp.probe","农场通知通道自检","仅用于检查模块通知通道");shape(17202,"qfp.probe","福利通知通道自检","仅用于检查模块通知通道");
    for(int i:new int[]{17201,17202}){Notification n=note(i).n;eq(n.extras.size(),0);eq(n.timeout,60000L);eq(n.alert,1);eq(n.group,"qfp.probe");check(!n.title.contains("任务已完成"),"not a completion");}
    nm.enabled=false;diag(method(0,"clearProbe"),"probe_cleared");eq(nm.cancels,2);eq(nm.live.size(),2);check(note(17101)!=null&&note(17102)!=null,"real posts preserved");nm.enabled=true;
    nm.mode="probe-fail";no(method(0,"probe"),"framework_error");eq(nm.live.size(),2);nm.mode="live";
    System.out.println("PASS fixed module sender, independent flows/rounds, duration floor/24h, two silent diagnostic IDs and narrow cleanup");
  }
  static void pending(long now) throws Exception {
    String a=id(now,30);nm.mode="queue";int n=nm.calls;no(finish("farm",a,0),"pending");
    for(int i=0;i<5;i++)no(finish("farm",a,0),"pending");eq(nm.calls,n+1);nm.live.putAll(nm.queue);nm.queue.clear();
    yes(finish("farm",a,0),"recovered");yes(finish("farm",a,0),"duplicate");eq(nm.calls,n+1);
    String lost=id(now,31);nm.mode="drop";no(finish("farm",lost,0),"pending");nm.mode="live";yes(finish("farm",id(now,32),0),"posted");no(finish("farm",lost,0),"pending");
    String uncertain=id(now,33);nm.mode="throw-after";n=nm.calls;no(finish("welfare",uncertain,0),"pending");yes(finish("welfare",uncertain,0),"recovered");eq(nm.calls,n+1);
    nm.mode="deny";String deny=id(now,34);n=nm.calls;no(finish("farm",deny,0),"notify_denied");no(finish("farm",deny,0),"pending");eq(nm.calls,n+1);
    nm.mode="deny-race";String race=id(now,35);n=nm.calls;no(finish("farm",race,0),"manager_disabled");no(finish("farm",race,0),"manager_disabled");eq(nm.calls,n+1);
    nm.enabled=true;nm.mode="live";yes(finish("farm",race,0),"posted");nm.mode="disable-return";String off=id(now,36);
    no(finish("farm",off,0),"manager_disabled");nm.mode="live";nm.enabled=true;no(finish("farm",off,0),"pending");
    // Make only the final snapshot fail. On retry the real on-disk PENDING and exact active receipt recover it.
    String io=id(now,37);File bad=new File(c.dir,"qfp-auto-done-v1-welfare.bin.new");nm.once=()->check(bad.mkdir(),"fixture");n=nm.calls;
    no(finish("welfare",io,0),"journal_error");check(bad.delete(),"fixture cleanup");yes(finish("welfare",io,0),"recovered");eq(nm.calls,n+1);
    CountDownLatch start=new CountDownLatch(1);ExecutorService pool=Executors.newFixedThreadPool(2);String concurrent=id(now,38);n=nm.calls;
    try{List<Future<String>> out=new ArrayList<>();for(int i=0;i<2;i++)out.add(pool.submit(()->{start.await();Bundle b=finish("farm",concurrent,0);check(b.getBoolean("ack"),"serial ACK");return b.getString("code");}));
      start.countDown();Set<String> codes=new HashSet<>();for(Future<String> f:out)codes.add(f.get(3,TimeUnit.SECONDS));eq(codes,Set.of("posted","duplicate"));eq(nm.calls,n+1);
    }finally{pool.shutdownNow();}
    System.out.println("PASS delayed/absent/wrong-round evidence, IPC/permission/storage failure, no poll repost, concurrent callers");
  }
  static void ledger(File dir,long start,boolean expired) throws Exception {
    try(DataOutputStream d=new DataOutputStream(new FileOutputStream(new File(dir,"qfp-auto-done-v1-farm.bin")))){d.writeInt(0x51465031);d.writeInt(256);
      for(int i=0;i<256;i++){d.writeUTF(id(i==0&&expired?start-DAY-300000:start,1000+i));d.writeInt(0);d.writeLong(0);d.writeLong(i);d.writeByte(1);}}
  }
  static void bounds(File dir,long now) throws Exception {Context main=c;use(new Context(dir));String a=id(now,2000);ledger(dir,now,false);
    no(finish("farm",a,0),"journal_full");eq(nm.calls,0);yes(finish("welfare",a,0),"posted");ledger(dir,now,true);yes(finish("farm",a,0),"posted");yes(finish("farm",id(now,1001),0),"duplicate");
    Files.write(new File(dir,"qfp-auto-done-v1-farm.bin").toPath(),new byte[]{1});int n=nm.calls;no(finish("farm",id(now,2001),0),"journal_error");eq(nm.calls,n);
    File bad=new File(dir,"qfp-auto-done-v1-welfare.bin.new");check(bad.mkdir(),"fixture");no(finish("welfare",id(now,2002),0),"journal_error");eq(nm.calls,n);check(bad.delete(),"fixture cleanup");
    use(main);System.out.println("PASS bounded 12 KB journal, safe expiry/full handling, corrupt/unwritable state never posts or ACKs");}
  static void oldSdk(File dir,long now){Context main=c;use(new Context(dir));Build.VERSION.SDK_INT=25;c.granted=false;
    Bundle s=method(Q,"status");diag(s,"ready");eq(s.getBoolean("channelRequired"),false);eq(s.getInt("channelImportance"),-1);eq(nm.creates,0);
    yes(finish("farm",id(now,4000),0),"posted");eq(note(17101).n.channel,null);nm.enabled=false;no(finish("farm",id(now,4001),0),"manager_disabled");
    Build.VERSION.SDK_INT=32;nm.enabled=true;nm.discardCreate=true;s=method(0,"status");diag(s,"channel_missing");check(!s.getBoolean("enabled")&&!s.getBoolean("channelExists"),"missing channel");
    nm.discardCreate=false;diag(method(0,"status"),"ready");Build.VERSION.SDK_INT=33;use(main);System.out.println("PASS Android 7/12/13 API branches, channel missing fails closed");}
  public static void main(String[] args) throws Exception {
    Locale.setDefault(new Locale("ar","EG"));File dir=new File(args[1]);use(new Context(dir));Path handoff=new File(dir,"fixture-start").toPath();
    if(args[0].equals("first")){long now=System.currentTimeMillis();Files.writeString(handoff,Long.toString(now));control(now);messages(now);pending(now);
      bounds(Files.createDirectory(dir.toPath().resolve("bounds")).toFile(),now);oldSdk(Files.createDirectory(dir.toPath().resolve("old")).toFile(),now);
    }else{long now=Long.parseLong(Files.readString(handoff));yes(finish("farm",id(now,1),0),"duplicate");yes(finish("welfare",id(now,1),0),"duplicate");
      no(finish("farm",id(now,31),0),"pending");eq(nm.calls,0);System.out.println("PASS fresh JVM / no active notifications: confirmed dedup and unresolved intent both survive");}
    eq(c.grants,0); // original notification methods never prepare package visibility
  }
}`);
  put('io.eta.quarkfarm.VisibilityCheck',String.raw`import static io.eta.quarkfarm.ProviderCheck.*;
import android.content.*; import android.content.pm.PackageManager; import android.net.Uri; import android.os.*;
import java.io.*; import java.util.concurrent.*;
public class VisibilityCheck {
  static final String OP="prepareHost";
  static void fields(Bundle b,boolean known,boolean can){eq(b.get("hostVisibilityKnown"),known);eq(b.get("hostCanQuery"),can);}
  static void status(int uid,String code,boolean known,boolean can){int n=c.grants;
    Bundle b=method(uid,"status");expect(b,code,!"manager_unavailable".equals(code),false);fields(b,known,can);eq(c.grants,n);}
  // Assert one module identity scope and no notification service / journal access on every prepare path.
  static void prepare(int uid,String code,boolean known,boolean can,int grants,int queries){
    int s=Binder.scopes(), g=c.grants, q=c.pm.queries, services=c.services, disk=c.dirReads;
    Bundle b=method(uid,OP);expect(b,code,"host_visible".equals(code),false);fields(b,known,can);
    eq(Binder.scopes(),s+1);eq(c.grants,g+grants);eq(c.pm.queries,q+queries);eq(c.services,services);eq(c.dirReads,disk);
  }
  static void controls(){
    Bundle poison=new Bundle(){@Override public void setClassLoader(ClassLoader l){throw new AssertionError("untrusted extras touched");}};
    for(int u:new int[]{Q,1000,SELF+1,100000+Q,100000+SELF,102000,100000}){
      Bundle b=call(u,OP,"x",poison);no(b,"denied");check(!b.containsKey("hostVisibilityKnown"),"leaked state");}
    Bundle arg=new Bundle();arg.putString("uri","content://other/elsewhere");Bundle fd=new Bundle();fd.fd=true;
    Bundle malformed=new Bundle(){public boolean isEmpty(){throw new IllegalStateException();}};
    for(int u:new int[]{0,2000,SELF}){no(call(u,OP,"",null),"bad_args");no(call(u,OP,null,arg),"bad_args");
      no(call(u,OP,null,fd),"bad_args");no(call(u,OP,null,malformed),"bad_args");}
    eq(c.grants,0);eq(c.pm.queries,0);eq(c.services,0);eq(c.dirReads,0);
  }
  static void modern() throws Exception {
    controls();status(2000,"ready",true,false);c.pm.denyQuery=true;status(SELF,"ready",false,false);
    c.pm.denyQuery=false;c.pm.visible=false;status(0,"ready",false,false);no(method(Q,"status"),"denied");
    prepare(0,"host_grant_failed",false,false,1,2);c.pm.visible=true;
    c.granted=false;status(Q,"permission_denied",true,false);c.managerPresent=false;status(0,"manager_unavailable",true,false);
    prepare(2000,"host_visible",true,true,1,2);prepare(0,"host_visible",true,true,0,1);prepare(SELF,"host_visible",true,true,0,1);
    int g=c.grants;Bundle empty=call(SELF,OP,null,new Bundle());diag(empty,"host_visible");fields(empty,true,true);eq(c.grants,g);
    status(0,"manager_unavailable",true,true);no(method(Q,OP),"denied");no(method(Q,"probe"),"denied");no(method(Q,"clearProbe"),"denied");
    no(call(2000,"finish","farm",null),"denied");no(call(SELF+1,"finish","farm",null),"denied");
    Uri u=Uri.parse("content://io.eta.quarkfarm.autodone/visibility");unsupported(()->p.query(u,null,null,null,null));unsupported(()->p.getType(u));
    unsupported(()->p.insert(u,null));unsupported(()->p.update(u,null,null,null));unsupported(()->p.delete(u,null,null));
    for(String mode:new String[]{"r","rw"})try{p.openFile(u,mode);throw new AssertionError("marker opened");}catch(FileNotFoundException expected){}
    // Grant silently ignored; failed grant; grant then failed re-read; initially unknown then observable.
    c.pm.hostCanQuery=false;c.grantMode="discard";prepare(SELF,"host_not_visible",true,false,1,2);
    c.grantMode="throw";prepare(2000,"host_grant_failed",true,false,1,2);
    c.grantMode="break-query";prepare(0,"host_visibility_unknown",false,false,1,2);
    c.grantMode="repair-query";prepare(SELF,"host_visible",true,true,1,2);
    c.pm.hostCanQuery=false;c.grantMode="throw-after";prepare(2000,"host_grant_failed",true,true,1,2);
    eq(nm.calls,0);eq(nm.cancels,0);eq(c.dirReads,0);
    System.out.println("PASS prepareHost ACL/schema, one Binder scope, exact read-only marker, pre/post query, grant failure/no-op, no business effects");
  }
  static void receive(BroadcastReceiver r,Context x,Intent i){Binder.caller(1000);try{r.onReceive(x,i);}finally{eq(Binder.getCallingUid(),1000);Binder.caller(SELF);}}
  static void receiver(File dir) throws Exception {
    use(new Context(dir));BroadcastReceiver r=(BroadcastReceiver)Class.forName(M+".DoneProvider$VisibilityReceiver").getConstructor().newInstance();
    Intent boot=new Intent(Intent.ACTION_BOOT_COMPLETED),replace=new Intent(Intent.ACTION_MY_PACKAGE_REPLACED);
    receive(r,c,null);for(String a:new String[]{null,"android.intent.action.PACKAGE_REPLACED","android.intent.action.LOCKED_BOOT_COMPLETED","other"})receive(r,c,new Intent(a));
    Context foreign=new Context(dir){public String getPackageName(){Binder.module();return "com.quark.browser";}};receive(r,foreign,boot);
    eq(foreign.grants,0);eq(foreign.pm.queries,0);eq(c.grants,0);eq(c.pm.queries,0);
    int scopes=Binder.scopes();receive(r,c,boot);eq(Binder.scopes(),scopes+1);eq(c.grants,1);eq(c.pm.queries,2);
    receive(r,c,replace);eq(c.grants,1);eq(c.pm.queries,3);c.pm.hostCanQuery=false;receive(r,c,replace);eq(c.grants,2);eq(c.pm.queries,5);
    c.pm.hostCanQuery=false;c.grantMode="throw";receive(r,c,boot);eq(c.grants,3);eq(c.pm.queries,7);
    c.grantMode="effective";CountDownLatch start=new CountDownLatch(1);ExecutorService pool=Executors.newFixedThreadPool(2);
    try{Future<Void> a=pool.submit(()->{start.await();receive(r,c,boot);return null;});
      Future<Bundle> b=pool.submit(()->{start.await();return method(2000,OP);});start.countDown();
      a.get(5,TimeUnit.SECONDS);Bundle answer=b.get(5,TimeUnit.SECONDS);diag(answer,"host_visible");fields(answer,true,true);
    }finally{pool.shutdownNow();}
    eq(c.grants,4);eq(c.pm.queries,10);eq(c.services,0);eq(c.dirReads,0);eq(nm.calls,0);eq(nm.creates,0);
    System.out.println("PASS receiver cold entry, exact boot/own-replace actions, identity restoration, receiver/call share one grant transition");
  }
  public static void main(String[] args) throws Exception {File dir=new File(args[1]);use(new Context(dir));
    if(args[0].equals("missing-api")){
      try{PackageManager.class.getMethod("canPackageQuery",String.class,String.class);throw new AssertionError("invalid missing-method fixture");}catch(NoSuchMethodException expected){}
      c.pm.hostCanQuery=true;status(0,"ready",false,false);prepare(2000,"host_visibility_unknown",false,false,1,0);
      System.out.println("PASS API 33 missing reflective method: status and prepare both report unknown");
    }else{modern();receiver(dir);use(new Context(dir));for(int sdk:new int[]{24,30,32}){
        Build.VERSION.SDK_INT=sdk;c.pm.hostCanQuery=true;status(0,"ready",false,false);prepare(SELF,"host_visibility_unknown",false,false,1,0);}
      System.out.println("PASS API 24/30/32: no reverse-visibility API, no fabricated confirmation");}
    eq(dir.list().length,0);
  }
}`);
  put('io.eta.quarkfarm.RelayCheck',String.raw`import static io.eta.quarkfarm.ProviderCheck.*;
import android.content.*; import android.os.*; import java.io.*; import java.util.concurrent.*;
public class RelayCheck {
  static final String DESC="io.eta.quarkfarm.autodone.v1", ACT="io.eta.quarkfarm.action.AUTO_DONE_BIND", CLS=M+".DoneProvider$CompletionRelay";
  static final int OTHER=10999; static IBinder ep;
  static Intent target(String action,String pkg,String cls){return new Intent(action).setComponent(new ComponentName(pkg,cls));}
  static Intent target(){return target(ACT,M,CLS);}
  static BroadcastReceiver receive(Context ctx,Intent i,boolean ordered,int sender){
    BroadcastReceiver r=new DoneProvider.CompletionRelay(); r.ordered=ordered;
    r.resultCode=-1;r.resultData="seed";r.resultExtras=new Bundle();r.resultExtras.putInt("uid",Q);r.resultExtras.putString("endpoint","seed");
    Binder.caller(sender);try{r.onReceive(ctx,i);}finally{eq(Binder.getCallingUid(),sender);Binder.caller(SELF);}return r;
  }
  static IBinder endpoint(Context ctx,int sender){BroadcastReceiver r=receive(ctx,target(),true,sender);
    eq(r.writes,1);eq(r.resultCode,-1);eq(r.resultData,null);eq(r.resultExtras.size(),1);
    IBinder b=r.resultExtras.getBinder("endpoint");check(b!=null,"missing endpoint");return b;}
  static void canceled(BroadcastReceiver r){eq(r.writes,1);eq(r.resultCode,0);eq(r.resultData,null);eq(r.resultExtras,null);}
  static Parcel token(String s){Parcel p=new Parcel();p.writeInterfaceToken(s);return p;}
  static Parcel strings(String k,String id){Parcel p=token(DESC);p.writeString(k);p.writeString(id);return p;}
  static Parcel body(String k,String id,long ms){Parcel p=strings(k,id);p.writeLong(ms);return p;}
  static boolean tx(int uid,int code,Parcel in,Parcel out,int flags) throws RemoteException {
    Binder.caller(uid);try{return ep.transact(code,in,out,flags);}finally{eq(Binder.getCallingUid(),uid);Binder.caller(SELF);}}
  static int rpc(int uid,int code,Parcel in) throws RemoteException {Parcel out=new Parcel();check(tx(uid,code,in,out,0),"transaction unhandled");
    out.readException();if(code==1){eq(out.dataAvail(),8);eq(out.readInt(),1);}eq(out.dataAvail(),4);int bit=out.readInt();eq(out.dataAvail(),0);return bit;}
  static void ping(int uid,int bit) throws RemoteException {eq(rpc(uid,1,token(DESC)),bit);}
  static void untouched(){eq(c.services,0);eq(c.dirReads,0);eq(c.grants,0);eq(c.pm.queries,0);eq(nm.calls,0);eq(nm.creates,0);eq(nm.cancels,0);eq(c.dir.list().length,0);}
  static void routes(Context wrapper) throws Exception {
    for(Intent i:new Intent[]{null,new Intent(ACT),new Intent(ACT).setPackage(M),target(null,M,CLS),target("wrong",M,CLS),target(ACT,"other",CLS),target(ACT,M,CLS+"X")})
      eq(receive(wrapper,i,true,Q).writes,0);
    eq(receive(wrapper,target(),false,Q).writes,0);
    Context foreign=new Context(c.dir){public String getPackageName(){return "other";}};
    canceled(receive(null,target(),true,Q));canceled(receive(foreign,target(),true,Q));
    canceled(receive(new Context(c.dir){public Context getApplicationContext(){return foreign;}},target(),true,Q));
    canceled(receive(new Context(c.dir){public Context getApplicationContext(){return null;}},target(),true,Q));
    Build.VERSION.SDK_INT=23;canceled(receive(wrapper,target(),true,Q));Build.VERSION.SDK_INT=33;
    // The receiver wrapper is not the app; all its PM and service access would be on the wrong fixture.
    wrapper.pm.visible=false;c.pm.visible=false;ep=endpoint(wrapper,OTHER);eq(endpoint(wrapper,Q),ep);
    eq(c.pm.appLookups,0);eq(wrapper.pm.appLookups,0);untouched();eq(ep.getInterfaceDescriptor(),DESC);
    Parcel meta=new Parcel();check(tx(OTHER,IBinder.INTERFACE_TRANSACTION,new Parcel(),meta,0),"descriptor query");eq(meta.readString(),DESC);eq(meta.dataAvail(),0);
    ping(Q,0);ping(SELF,1);c.pm.visible=true;eq(c.pm.hostCanQuery,false);ping(Q,1);
    for(int u:new int[]{OTHER,0,2000,1000,Q+100000,SELF+100000})ping(u,0);
    c.pm.quark=Q+1;ping(Q,0);ping(Q+1,1);c.pm.quark=Q;
    for(int code:new int[]{1,2})try{rpc(Q,code,token("wrong"));throw new AssertionError("wrong descriptor accepted");}catch(SecurityException expected){}
    Parcel tail=token(DESC);tail.writeInt(1);try{rpc(Q,1,tail);throw new AssertionError("ping accepted tail");}catch(IllegalArgumentException expected){}
    String run=id(System.currentTimeMillis(),10);
    for(int code:new int[]{0,3,0x5f444d50})eq(tx(Q,code,body("farm",run,0),new Parcel(),0),false);
    for(int code:new int[]{1,2}){eq(tx(Q,code,body("farm",run,0),null,0),false);eq(tx(Q,code,body("farm",run,0),new Parcel(),IBinder.FLAG_ONEWAY),false);}
    untouched();eq(wrapper.pm.queries,0);eq(wrapper.services,0);eq(wrapper.dirReads,0);
    System.out.println("PASS explicit ordered bind only, clean binder result, no sender trust, current transaction UID ping, no reverse query/grant or notification");
  }
  static void schema(long now) throws Exception {
    String r=id(now,20);
    for(int u:new int[]{OTHER,0,2000,1000,Q+100000,SELF+100000}){Parcel b=body("farm",r,0);eq(rpc(u,2,b),0);eq(b.bodyReads,0);}
    c.pm.visible=false;Parcel denied=body("farm",r,0);eq(rpc(Q,2,denied),0);eq(denied.bodyReads,0);c.pm.visible=true;
    for(String k:new String[]{null,"", "probe","clearProbe","prepareHost","Farm","x".repeat(1000)})eq(rpc(Q,2,body(k,r,0)),0);
    for(String s:new String[]{null,"",r+"a",r.substring(1),"A"+r.substring(1),"ａ"+r.substring(1)})eq(rpc(Q,2,body("farm",s,0)),0);
    for(long ms:new long[]{-1,DAY+1,Long.MAX_VALUE})eq(rpc(Q,2,body("farm",r,ms)),0);
    Parcel extra=body("farm",r,0);extra.writeInt(7);Parcel fd=body("farm",r,0);fd.fd=true;
    Parcel half=strings("farm",r);half.writeInt(0);Parcel length=token(DESC);length.writeInt(Integer.MAX_VALUE);
    for(Parcel b:new Parcel[]{token(DESC),length,strings("farm",r),half,extra,fd,body("farm",id(now-150000,20),0)})eq(rpc(Q,2,b),0);
    untouched();System.out.println("PASS finish deny before body read; closed primitive frame, truncated long, tails, FDs, invalid IDs/durations/window");
  }
  static void shared(long now) throws Exception {
    String a=id(now,31),b=id(now,32),pending=id(now,33);c.granted=false;eq(rpc(Q,2,body("farm",a,0)),0);eq(nm.calls,0);eq(c.dirReads,0);
    c.granted=true;eq(rpc(Q,2,body("farm",a,0)),1);yes(finish("farm",a,0),"duplicate");eq(nm.calls,1);
    yes(finish("welfare",b,0),"posted");eq(rpc(SELF,2,body("welfare",b,0)),1);eq(rpc(Q,2,body("welfare",b,1)),0);eq(nm.calls,2);
    nm.mode="queue";eq(rpc(Q,2,body("welfare",pending,0)),0);no(finish("welfare",pending,0),"pending");eq(nm.calls,3);
    nm.live.putAll(nm.queue);nm.queue.clear();nm.mode="live";eq(rpc(Q,2,body("welfare",pending,0)),1);eq(nm.calls,3);
    String race=id(now,34);CountDownLatch go=new CountDownLatch(1);ExecutorService pool=Executors.newFixedThreadPool(2);
    try{Future<Integer> wire=pool.submit(()->{go.await();return rpc(Q,2,body("farm",race,0));});
      Future<Bundle> provider=pool.submit(()->{go.await();return finish("farm",race,0);});go.countDown();
      eq(wire.get(5,TimeUnit.SECONDS),1);eq(provider.get(5,TimeUnit.SECONDS).getBoolean("ack"),true);eq(nm.calls,4);
    }finally{pool.shutdownNow();}
    eq(c.grants,0);eq(c.pm.queries,0);eq(nm.cancels,0);
    System.out.println("PASS Binder/provider use one notification gate, lock and journal: duplicate, conflict, pending/recovery and concurrent finish");
  }
  public static void main(String[] args) throws Exception {File dir=new File(args[1]);use(new Context(dir));
    Context wrapper=new Context(dir){public Context getApplicationContext(){Binder.module();return c;}};
    if(args[0].equals("no-put")){
      try{Bundle.class.getMethod("putBinder",String.class,IBinder.class);throw new AssertionError("invalid missing-API fixture");}catch(NoSuchMethodException expected){}
      canceled(receive(wrapper,target(),true,Q));untouched();System.out.println("PASS missing Bundle.putBinder: no stale success or endpoint");return;
    }
    routes(wrapper);if(args[0].equals("normal")){long now=System.currentTimeMillis();schema(now);shared(now);}
    eq(wrapper.pm.appLookups,0);eq(wrapper.services,0);eq(wrapper.dirReads,0);
  }
}`);
  const sep=path.delimiter, runtime=[mock,prod,jar].join(sep), dir=path.join(work,'private');
  fs.mkdirSync(dir);run('javac',[...jc,'-classpath',[prod,jar].join(sep),'-d',mock,...src]);
  for(const phase of ['first','restart']) run('java',['-classpath',runtime,'io.eta.quarkfarm.ProviderCheck',phase,dir]);
  const visDir=path.join(work,'visibility-only'), missing=path.join(work,'missing-api');
  fs.mkdirSync(visDir); fs.mkdirSync(missing);
  run('java',['-classpath',runtime,'io.eta.quarkfarm.VisibilityCheck','modern',visDir]);
  // Same production bytecode at SDK_INT=33, this time with the public method genuinely absent.
  run('javac',[...jc,'-classpath',runtime,'-d',missing,putPM(false)]);
  run('java',['-classpath',missing+sep+runtime,'io.eta.quarkfarm.VisibilityCheck','missing-api',visDir]);
  const relayDir=path.join(work,'relay'), noPut=path.join(work,'no-put-binder');
  fs.mkdirSync(relayDir); fs.mkdirSync(noPut);
  run('java',['-classpath',runtime,'io.eta.quarkfarm.RelayCheck','normal',relayDir]);
  run('java',['-classpath',missing+sep+runtime,'io.eta.quarkfarm.RelayCheck','ping-only',visDir]);
  run('javac',[...jc,'-classpath',runtime,'-d',noPut,putBundle(false)]);
  run('java',['-classpath',noPut+sep+runtime,'io.eta.quarkfarm.RelayCheck','no-put',visDir]);
  console.log('PASS notify-provider offline suite (one CPU, 48 MiB JVM heaps; no install, APK build or notifications)');
} finally { fs.rmSync(work,{recursive:true,force:true}); }
