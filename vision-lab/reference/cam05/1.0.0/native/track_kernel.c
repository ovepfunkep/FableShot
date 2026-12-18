#include <math.h>
#include <stdint.h>
#include <stdlib.h>

static int clampi(int x,int lim){return x<0?0:x>=lim?lim-1:x;}
static int ix(double x,double y,int w,int h){
    return clampi((int)nearbyint(y),h)*w+clampi((int)nearbyint(x),w);
}
/* xy is the in-frame segment already produced by the reference lattice. */
__declspec(dllexport) int track(const float *gray,const double *rings,const double *fg,
        const double *xy,int len,int w,int h,double px,double py,double vx,double vy,
        double d,double radius,double cx,double cy,double *scratch,int *hits,double *merits){
    double *ridge=scratch,*smooth=ridge+len,*ink=smooth+len,*contrast=ink+len;
    for(int i=0;i<len;i++){
        double x=xy[2*i],y=xy[2*i+1];
        int c=ix(x,y,w,h);
        double k=fmin(2.2,fmax(.75,1+((x-px)*vx+(y-py)*vy)/radius*.65))*d*.5+1.4;
        double dif=fmin(gray[ix(x-k*vy,y+k*vx,w,h)],gray[ix(x+k*vy,y-k*vx,w,h)])-gray[c];
        ridge[i]=fmin(60,fmax(0,dif));
        contrast[i]=fg[c];
        ink[i]=contrast[i]>23 && gray[c]<150 && rings[c]<.96;
    }
    for(int i=0;i<len;i++){
        double sum=0;
        for(int j=i-3;j<=i+3;j++){int t=j<0?-j:j>=len?2*len-j-2:j;sum+=ridge[t];}
        smooth[i]=(float)(sum/7);
    }
    int total=0;
    for(int j=10;j+44<len;j++){
        if(!ink[j]||ink[j-1])continue;
        int c=ix(xy[2*j],xy[2*j+1],w,h);
        if(rings[c]>.92||hypot(xy[2*j]-cx,xy[2*j+1]-cy)>=hypot(xy[2*len-2]-cx,xy[2*len-1]-cy))continue;
        int n=0,above=0;double sum=0;
        for(int k=j;k<j+14;k++)n+=(int)ink[k];
        for(int k=j-7;k<j-2;k++)above+=contrast[k]>28;
        for(int k=j+4;k<j+23;k++)sum+=smooth[k];
        if(n<12||above>=3||sum<19*13)continue;
        int span=len-j-4,blocks=span/18>2?span/18:2;
        int valid=0,strong=0,supported=0,offset=j+4;
        double energy=0;
        for(int b=0;b<blocks;b++){
            int width=span/blocks+(b<span%blocks),pass=0;
            for(int t=0;t<width;t++){double val=smooth[offset++];pass+=val>11;energy+=fmin(val,48);}
            supported+=pass;
            valid+=pass>.42*width;strong+=pass>.50*width;
        }
        if(valid<.48*blocks||supported<.43*span)continue;
        hits[total]=j;
        merits[total++]=(energy+15.*span*strong/blocks)/radius;
    }
    return total;
}
