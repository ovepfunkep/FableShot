/* Evaluate each possible cap on the original integer pixel grid. */
#include <math.h>
#include <stdint.h>

static float pixel(const float *im, int w, int h, double x, double y) {
    int a=(int)nearbyint(x), b=(int)nearbyint(y);
    if(a<0)a=0;
    if(a>=w)a=w-1;
    if(b<0)b=0;
    if(b>=h)b=h-1;
    return im[b*w+a];
}

__declspec(dllexport) void caps(const float *gray,const float *dark,int w,int h,
    const int32_t *points,int count,double vx,double vy,double flank,float *out) {
    const int longitudinal[]={3,6,9,12,15,21,28,36};
    const int inside[]={2,4,7,10}, before[]={-3,-5,-8};
    for(int i=0;i<count;i++) {
        int x=points[2*i],y=points[2*i+1];
        float response[2]={0,0}, paper=0, shaft=0;
        for(int k=0;k<8;k++) {
            double a=x+longitudinal[k]*vx,b=y+longitudinal[k]*vy;
            float c=pixel(gray,w,h,a,b);
            float l=pixel(gray,w,h,a-vy*flank,b+vx*flank);
            float r=pixel(gray,w,h,a+vy*flank,b-vx*flank);
            response[k/4]+=fminf(l-c,r-c);
        }
        for(int k=0;k<4;k++) shaft+=pixel(dark,w,h,x+inside[k]*vx,y+inside[k]*vy);
        for(int k=0;k<3;k++) paper+=pixel(dark,w,h,x+before[k]*vx,y+before[k]*vy);
        shaft/=4;
        float change=shaft-paper/3, near=response[0]/4, far=response[1]/4;
        out[i]=(change>22 && shaft>30 && near>12 && far>6)
            ? fminf(90,change)+.60f*fminf(85,near)+.45f*fminf(65,far) : -1;
    }
}
